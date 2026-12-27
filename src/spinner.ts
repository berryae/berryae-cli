const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
const SPINNER_INTERVAL_MS = 80;

export interface SpinnerOptions {
  suppress?: boolean;
  noColor?: boolean;
  isTTY?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface SpinnerHandle {
  readonly active: boolean;
  update: (message: string) => void;
  stop: () => void;
}

export function shouldEnableSpinner(opts: SpinnerOptions = {}): boolean {
  if (opts.suppress || opts.noColor) return false;
  const env = opts.env ?? process.env;
  if (env.NO_COLOR) return false;
  const ci = (env.CI || '').trim().toLowerCase();
  if (ci === 'true' || ci === '1') return false;
  const tty = opts.isTTY !== undefined ? opts.isTTY : Boolean(process.stderr.isTTY);
  return tty;
}

export function createSpinner(
  initialMessage: string,
  opts: SpinnerOptions = {}
): SpinnerHandle {
  if (!shouldEnableSpinner(opts)) {
    return {
      active: false,
      update: () => {},
      stop: () => {},
    };
  }

  let message = initialMessage;
  let frameIndex = 0;
  let stopped = false;

  const render = () => {
    if (stopped) return;
    const frame = SPINNER_FRAMES[frameIndex % SPINNER_FRAMES.length];
    frameIndex += 1;
    process.stderr.write(`\r\x1b[K${frame} ${message}`);
  };

  render();
  const timer = setInterval(render, SPINNER_INTERVAL_MS);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    active: true,
    update(nextMessage: string) {
      if (stopped) return;
      message = nextMessage;
      render();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      process.stderr.write('\r\x1b[K');
    },
  };
}

export async function withSpinner<T>(
  message: string,
  fn: (update: (nextMessage: string) => void) => Promise<T>,
  opts: SpinnerOptions = {}
): Promise<T> {
  const spinner = createSpinner(message, opts);
  try {
    return await fn(spinner.update);
  } finally {
    spinner.stop();
  }
}
