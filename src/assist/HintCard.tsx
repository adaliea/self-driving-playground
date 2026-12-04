import { Check, CheckCircle2, ChevronLeft, ChevronRight, Copy, Lightbulb, Loader2, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { HintMarkdown } from './HintMarkdown';
import { Sparkline } from './Sparkline';
import type { HintCardModel } from './view';

interface HintCardProps {
  card: HintCardModel;
  onNext?: () => void;
  onPrevious?: () => void;
  /** "Not now" */
  onClose: () => void;
  onDisable: () => void;
}

/** The hint card shown next to the code, like a richer editor hover. */
export function HintCard({ card, onNext, onPrevious, onClose, onDisable }: HintCardProps) {
  const bodyRef = useRef<HTMLDivElement>(null);

  // A new step starts at the top.
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [card.step, card.title]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      onClose();
    }
  };

  return (
    <div
      className="assist-card"
      role="complementary"
      aria-label={`Hint: ${card.label}`}
      data-origin={card.origin}
      data-resolved={card.resolved || undefined}
      onKeyDown={onKeyDown}
    >
      <div className="assist-card-header">
        <Lightbulb size={14} aria-hidden="true" className="assist-card-bulb" />
        <span className="assist-card-label">{card.label}</span>
        <span className="assist-card-origin" data-origin={card.origin}>
          {card.origin === 'claude' ? (
            <>
              <Sparkles size={10} aria-hidden="true" />
              From Claude
            </>
          ) : (
            'Written hint'
          )}
        </span>
        <button type="button" className="assist-card-icon-button" onClick={onClose} title="Not now (Esc)" aria-label="Close hint">
          <X size={13} aria-hidden="true" />
        </button>
      </div>

      <div ref={bodyRef} className="assist-card-body" aria-live="polite">
        {card.resolved ? (
          <div className="assist-card-resolved" role="status">
            <CheckCircle2 size={14} aria-hidden="true" />
            Looks fixed — nice.
          </div>
        ) : null}
        {card.evidence ? <p className="assist-card-evidence">{card.evidence}</p> : null}
        {/* The chart shows what went wrong; later steps need the room for the explanation. */}
        {card.series && card.step === 0 ? <Sparkline series={card.series} /> : null}
        <h3 className="assist-card-title">{card.title}</h3>
        <HintMarkdown markdown={card.markdown} />
        {card.snippet ? <Snippet code={card.snippet} /> : null}
        <AiStatus card={card} />
      </div>

      <div className="assist-card-footer">
        {card.stepCount > 1 ? (
          <div className="assist-card-steps" aria-label={`Step ${card.step + 1} of ${card.stepCount}`} role="img">
            {Array.from({ length: card.stepCount }, (_, index) => (
              <span key={index} className="assist-card-step-dot" data-current={index === card.step || undefined} />
            ))}
          </div>
        ) : null}
        <div className="assist-card-actions">
          {onPrevious ? (
            <button type="button" className="assist-card-button" onClick={onPrevious} aria-label="Previous step">
              <ChevronLeft size={13} aria-hidden="true" />
            </button>
          ) : null}
          {onNext ? (
            <button type="button" className="assist-card-button" data-primary onClick={onNext}>
              Show more
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          ) : null}
          <button type="button" className="assist-card-button" onClick={onClose}>
            Not now
          </button>
        </div>
        <button type="button" className="assist-card-disable" onClick={onDisable}>
          Turn off hints
        </button>
      </div>
    </div>
  );
}

function AiStatus({ card }: { card: HintCardModel }) {
  if (!card.ai || card.resolved) return null;
  if (card.ai.status === 'loading') {
    return (
      <p className="assist-card-ai" role="status">
        <Loader2 size={12} aria-hidden="true" className="assist-spin" />
        Claude is reading your code…
      </p>
    );
  }
  if (card.ai.status === 'unavailable') {
    return <p className="assist-card-ai">{card.ai.message}</p>;
  }
  if (card.origin === 'written') {
    return (
      <p className="assist-card-ai" data-ready>
        <Sparkles size={12} aria-hidden="true" />
        Claude looked at your code: its hint is the last step.
      </p>
    );
  }
  return null;
}

function Snippet({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <div className="assist-snippet">
      <pre className="assist-code">
        <code>{code}</code>
      </pre>
      <button
        type="button"
        className="assist-snippet-copy"
        onClick={() => {
          navigator.clipboard?.writeText(code).then(
            () => setCopied(true),
            () => undefined,
          );
        }}
        aria-label={copied ? 'Copied' : 'Copy snippet'}
        title={copied ? 'Copied' : 'Copy'}
      >
        {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}
