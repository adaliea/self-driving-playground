import type { AutopilotInput } from '../types';
import type { RuntimeInspectionSnapshot } from './inspection';
import {
  isSandboxFromFrameMessage,
  isSandboxRunReply,
  type GraphValues,
  type SandboxFromFrameMessage,
  type SandboxRunMessage,
  type SandboxToFrameMessage,
} from './protocol';

export interface SandboxRunResult {
  output: unknown;
  durationMs: number;
  inspection?: RuntimeInspectionSnapshot;
  graphs?: GraphValues;
}

/** The driver sent something it was not asked for, so its runner was stopped until the next load. */
export class SandboxMisbehaviorError extends Error {}

interface PendingRun {
  resolve: (value: SandboxRunResult) => void;
  reject: (error: Error) => void;
  timer: number;
  input: AutopilotInput;
  timeoutMs: number;
  inspect: boolean;
  /** The port the run went out on; unset while it waits for a runner. */
  sentOn?: MessagePort;
}

interface PendingLoad {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: number;
}

/**
 * A run's frame budget, as the runner always applied it. The worker reports how long the driver took,
 * and a run over budget restarts the driver.
 */
const frameBudgetMs = (timeoutMs: number) => Math.max(4, Math.min(100, timeoutMs));
/**
 * A run with no answer this long after its budget (plus the budgets of runs queued ahead of it)
 * counts as hung, and its runner is restarted. The slack covers messaging and a busy host thread.
 */
const HANG_SLACK_MS = 50;
/** A restart that has not come back after this long is asked for again. */
const RESTART_RETRY_MS = 1000;

const OVER_BUDGET_MESSAGE = 'Autopilot exceeded the frame budget and was restarted.';
const RESTARTED_MESSAGE = 'Autopilot code was restarted.';
const MISBEHAVED_MESSAGE = 'Autopilot sent messages it was not asked for, so it was stopped.';

/**
 * Runs user code in a sandboxed iframe's worker. Runs travel over a MessagePort straight to the
 * worker, so many drivers do not queue behind one runner page. The worker runs user code, so this
 * side times every run and stops a runner that sends anything but answers to runs it was given.
 */
export class SandboxClient {
  private iframe?: HTMLIFrameElement;
  private ready = false;
  private readyPromise?: Promise<void>;
  private readyResolve?: () => void;
  private readyReject?: (error: Error) => void;
  private readonly pendingRuns = new Map<number, PendingRun>();
  private readonly pendingLoads = new Map<number, PendingLoad>();
  private requestId = 1;
  private version = 1;
  /** The latest version sent to the runner; only its port and messages count. */
  private loadedVersion?: number;
  private port?: MessagePort;
  private loadError?: string;
  private stopped?: SandboxMisbehaviorError;
  private restartRequestedAt?: number;

  constructor(private readonly src = '/sandbox.html') {
    this.handleMessage = this.handleMessage.bind(this);
  }

  start(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;

    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
      const iframe = document.createElement('iframe');
      iframe.src = this.src;
      iframe.sandbox.add('allow-scripts');
      iframe.referrerPolicy = 'no-referrer';
      iframe.title = 'Autopilot code sandbox';
      iframe.style.position = 'absolute';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';
      iframe.setAttribute('aria-hidden', 'true');
      iframe.addEventListener('error', () => reject(new Error('Code runner failed to load.')));
      this.iframe = iframe;
      window.addEventListener('message', this.handleMessage);
      document.body.appendChild(iframe);

      window.setTimeout(() => {
        if (!this.ready) reject(new Error('Code runner did not become ready in time.'));
      }, 2500);
    });

    return this.readyPromise;
  }

  async loadCode(js: string): Promise<number> {
    await this.start();
    const version = this.version++;
    // The runner replaces the worker, so runs still out are lost.
    this.detachPort();
    this.failRuns(() => new Error(RESTARTED_MESSAGE));
    this.loadedVersion = version;
    this.loadError = undefined;
    this.stopped = undefined;
    this.restartRequestedAt = undefined;

    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pendingLoads.delete(version);
        reject(new Error('Code runner did not load code in time.'));
      }, 5000);

      this.pendingLoads.set(version, { resolve, reject, timer });
      this.send({ type: 'load-code', version, js });
    });
    return version;
  }

  async run(input: AutopilotInput, timeoutMs = 24, inspect = true): Promise<SandboxRunResult> {
    await this.start();
    if (this.stopped) throw this.stopped;
    if (this.loadedVersion === undefined || this.loadError !== undefined) throw new Error('Autopilot code is not loaded.');
    const id = this.requestId++;

    // The worker answers one run at a time, so a run sent behind others also waits out their budgets.
    const queuedAhead = this.pendingRuns.size;
    return new Promise<SandboxRunResult>((resolve, reject) => {
      const run: PendingRun = { resolve, reject, input, timeoutMs, inspect, timer: 0 };
      run.timer = window.setTimeout(() => this.handleHang(id), frameBudgetMs(timeoutMs) * (queuedAhead + 1) + HANG_SLACK_MS);
      this.pendingRuns.set(id, run);
      if (this.port) this.sendRun(id, run, this.port);
    });
  }

  dispose(): void {
    window.removeEventListener('message', this.handleMessage);
    this.detachPort();
    this.failRuns(() => new Error('Sandbox disposed.'));
    for (const pending of this.pendingLoads.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(new Error('Sandbox disposed.'));
    }
    this.pendingLoads.clear();
    this.iframe?.remove();
    this.iframe = undefined;
    this.ready = false;
  }

  private send(message: SandboxToFrameMessage): void {
    this.iframe?.contentWindow?.postMessage(message, '*');
  }

  private sendRun(id: number, run: PendingRun, port: MessagePort): void {
    run.sentOn = port;
    const message: SandboxRunMessage = { type: 'run-autopilot', id, input: run.input, inspect: run.inspect };
    port.postMessage(message);
  }

  private handleMessage(event: MessageEvent<unknown>): void {
    if (!this.iframe || event.source !== this.iframe.contentWindow) return;
    if (!isSandboxFromFrameMessage(event.data)) return;

    const message = event.data;
    if (message.type === 'sandbox-ready') {
      this.ready = true;
      this.readyResolve?.();
      return;
    }

    this.handleSandboxMessage(message, event.ports[0]);
  }

  private handleSandboxMessage(message: Exclude<SandboxFromFrameMessage, { type: 'sandbox-ready' }>, port: MessagePort | undefined): void {
    const current = message.version === this.loadedVersion;
    switch (message.type) {
      case 'code-loaded': {
        if (current && port && !this.stopped) this.attachPort(port);
        else port?.close();
        const pending = this.pendingLoads.get(message.version);
        if (!pending) return;
        window.clearTimeout(pending.timer);
        this.pendingLoads.delete(message.version);
        pending.resolve();
        break;
      }
      case 'code-load-error': {
        if (current) {
          this.loadError = message.message;
          this.detachPort();
          this.failRuns(() => new Error(message.message));
        }
        const pending = this.pendingLoads.get(message.version);
        if (!pending) return;
        window.clearTimeout(pending.timer);
        this.pendingLoads.delete(message.version);
        pending.reject(new Error(message.message));
        break;
      }
      case 'runner-misbehaved': {
        if (current) this.stop();
        // A driver that posts while it loads never finishes loading.
        const pending = this.pendingLoads.get(message.version);
        if (!pending) return;
        window.clearTimeout(pending.timer);
        this.pendingLoads.delete(message.version);
        pending.reject(new SandboxMisbehaviorError(MISBEHAVED_MESSAGE));
        break;
      }
    }
  }

  private attachPort(port: MessagePort): void {
    this.detachPort();
    this.port = port;
    this.restartRequestedAt = undefined;
    port.onmessage = (event) => this.handleReply(port, event.data);
    port.onmessageerror = () => this.stop();
    // Runs that were waiting for a runner, including ones a restart cut short, go out now.
    for (const [id, run] of this.pendingRuns) this.sendRun(id, run, port);
  }

  private detachPort(): void {
    if (!this.port) return;
    this.port.onmessage = null;
    this.port.onmessageerror = null;
    this.port.close();
    this.port = undefined;
  }

  /** Everything arriving here came from user code. Anything but an answer to a run we sent stops the runner. */
  private handleReply(port: MessagePort, message: unknown): void {
    if (port !== this.port) return;
    if (!isSandboxRunReply(message)) {
      this.stop();
      return;
    }
    const run = this.pendingRuns.get(message.id);
    if (!run || run.sentOn !== port) {
      this.stop();
      return;
    }
    window.clearTimeout(run.timer);
    this.pendingRuns.delete(message.id);

    if (message.type === 'run-error') {
      run.reject(new Error(message.stack ? `${message.message}\n${message.stack}` : message.message));
      return;
    }
    if (message.durationMs > frameBudgetMs(run.timeoutMs)) {
      // The runner used to cut such a run off at its budget, wiping the driver's state. Keep that rule.
      run.reject(new Error(OVER_BUDGET_MESSAGE));
      this.restartRunner();
      return;
    }
    run.resolve({ output: message.output, durationMs: message.durationMs, inspection: message.inspection, graphs: message.graphs });
  }

  private handleHang(id: number): void {
    const run = this.pendingRuns.get(id);
    if (!run) return;
    this.pendingRuns.delete(id);
    if (run.sentOn && run.sentOn === this.port) {
      run.reject(new Error(OVER_BUDGET_MESSAGE));
      this.restartRunner();
      return;
    }
    run.reject(new Error('Autopilot code timed out.'));
    // A restart that never came back is asked for again, so the driver is not stuck without a runner.
    if (this.restartRequestedAt !== undefined && performance.now() - this.restartRequestedAt > RESTART_RETRY_MS) this.restartRunner();
  }

  /** Replaces a hung or over-budget worker with a fresh one running the same code. */
  private restartRunner(): void {
    if (this.stopped || this.loadedVersion === undefined) return;
    if (this.port) {
      this.detachPort();
      // Runs already sent to the old worker go to the new one instead.
      for (const run of this.pendingRuns.values()) run.sentOn = undefined;
    } else if (this.restartRequestedAt !== undefined && performance.now() - this.restartRequestedAt <= RESTART_RETRY_MS) {
      return;
    }
    this.restartRequestedAt = performance.now();
    this.send({ type: 'restart-runner', version: this.loadedVersion });
  }

  /** Stops a runner that sent something it was not asked for, until the next load. */
  private stop(): void {
    if (this.stopped || this.loadedVersion === undefined) return;
    const error = new SandboxMisbehaviorError(MISBEHAVED_MESSAGE);
    this.stopped = error;
    this.detachPort();
    this.send({ type: 'stop-runner', version: this.loadedVersion });
    this.failRuns(() => error);
  }

  private failRuns(error: () => Error): void {
    for (const run of this.pendingRuns.values()) {
      window.clearTimeout(run.timer);
      run.reject(error());
    }
    this.pendingRuns.clear();
  }
}
