import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function git(cwd, args, input) {
  return execFileSync('git', ['--literal-pathspecs', ...args], {
    cwd, input, stdio: 'pipe', maxBuffer: 32 * 1024 * 1024
  });
}

const head = cwd => git(cwd, ['rev-parse', '--verify', 'HEAD']).toString().trim();

// Only private copies see the agent's index, commits, ignored files or build outputs.
export function openAttempt(cwd) {
  const base = head(cwd);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-loop-'));
  const dispose = () => fs.rmSync(dir,{recursive:true,force:true});
  const snapshot = name => {
    const dest = path.join(dir,name);
    git(cwd, ['clone','-q','--no-local','--depth=1','--no-tags','--',cwd,dest]);
    if (head(dest) !== base) throw new Error('Repository changed during attempt');
    return dest;
  };
  let workspace;
  try {
    workspace = snapshot('worker');
  } catch (err) {
    dispose();
    throw err;
  }
  let patch;
  let files;
  function collect(task, unrestricted) {
    git(workspace, ['add','-A']);
    const diff = ['diff','--cached','--no-renames',base];
    const names = git(workspace, [...diff,'--name-only','-z']).toString();
    if (names.includes('\ufffd')) throw new Error('Cannot verify non-UTF-8 paths');
    files = names.split('\0').filter(Boolean);
    const declared = (task.files || []).map(file=>file.replace(/^\.\//,'').replace(/\/+$/,''));
    const undeclared = files.filter(file => file.startsWith('.wallstack/') ||
      (!unrestricted && !declared.some(f=>file === f || file.startsWith(f+'/'))));
    patch = git(workspace, [...diff,'--binary','--full-index','--no-ext-diff','--no-textconv']);
    return {checked:true, changed:files, ok:files.length > 0 && !undeclared.length, undeclared};
  }
  function grade(name) {
    const dest = snapshot(name);
    if (patch?.length) git(dest, ['apply','--index','--binary','-'], patch);
    return dest;
  }
  function commit(task) {
    if (!files?.length || !patch?.length || head(cwd)!==base) throw new Error('Attempt base changed');
    const dirty = git(cwd, ['status','--porcelain','--untracked-files=all','--ignored','--',...files]);
    if (dirty.length) throw new Error('Attempt overlaps local edits. Resolve them before retrying.');
    git(cwd, ['apply','--index','--binary','-'],patch);
    try {
      const message = 'wallstack(loop): '+task.id+' '+task.title.slice(0,60);
      git(cwd,['commit','--only','-m',message,'--',...files]);
    } catch (err) {
      // Reverse only this exact patch. A concurrent edit makes --index fail safely.
      if (head(cwd) === base) git(cwd,['apply','--reverse','--index','--binary','-'],patch);
      throw err;
    }
  }
  return { workspace, collect, grade, commit, dispose };
}
