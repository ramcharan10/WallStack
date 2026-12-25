export const name = 'retry-payment-machine';

export const initial = {
  phase: 'idle',
  attempts: 0,
  charged: false
};

export const label = (s) => `${s.phase}(a=${s.attempts},c=${s.charged ? 1 : 0})`;

export const terminal = (s) => s.phase === 'succeeded' || s.phase === 'failed';

export const actions = {
  start(s) {
    if (s.phase !== 'idle') return null;
    return { ...s, phase: 'pending', attempts: 1 };
  },
  succeed(s) {
    if (s.phase !== 'pending') return null;
    return { ...s, phase: 'succeeded', charged: true };
  },
  transientError(s) {
    if (s.phase !== 'pending') return null;
    if (s.attempts >= 2) return { ...s, phase: 'failed' };
    return { ...s, phase: 'pending', attempts: s.attempts + 1 };
  }
};

export const invariants = {
  neverDoubleCharge: (s) => !s.charged || s.phase === 'succeeded',
  attemptsBounded: (s) => s.attempts <= 2
};
