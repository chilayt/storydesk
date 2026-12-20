import { useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Icon } from './components';
import sharedLabels from '../core/writing-effort-labels.json';
const labels: Record<string, string> = sharedLabels;

export const isThinkingOff = (value: string) => value === 'none' || value === 'disabled';
export const effortLabel = (value: string) => Object.hasOwn(labels, value) ? labels[value] : value;

// Stops always reflect the provider's order, with a real "off" value at the origin.
export function effortStops(efforts: string[]) {
  const off = efforts.find(isThinkingOff);
  return [...(off ? [off] : []), ...efforts.filter(value => !isThinkingOff(value))];
}

export function WritingEffort({ stops, selected, defaultEffort, disabled, busy, onSelect }: {
  stops: string[]; selected?: string; defaultEffort?: string; disabled: boolean; busy: boolean;
  onSelect: (value: string | null) => Promise<void>;
}) {
  const inputId = useId();
  const [preview, setPreview] = useState<string>();
  const pending = useRef<string | undefined>(undefined);
  const pointer = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const knownDefault = defaultEffort && stops.includes(defaultEffort) ? defaultEffort : undefined;
  const current = preview ?? selected ?? knownDefault;
  const index = current ? stops.indexOf(current) : stops.findIndex(value => !isThinkingOff(value));
  const position = Math.max(0, index);
  const intensity = !current || isThinkingOff(current) ? 0 : (position + 1) / stops.length;
  const style = {
    '--dial-position': `${stops.length > 1 ? position / (stops.length - 1) * 100 : 100}%`,
    '--dial-energy': intensity,
  } as CSSProperties;
  const readout = current ? effortLabel(current) : '默认';
  const sliderMax = Math.max(1, stops.length - 1);

  async function finish() {
    clearTimeout(timer.current);
    const value = pending.current;
    pending.current = undefined;
    if (!value || busy) return;
    if (value !== selected) await onSelect(value);
    setPreview(undefined);
  }

  function scrub(value: string) {
    if (disabled || busy || !value) return;
    setPreview(value);
    pending.current = value;
    clearTimeout(timer.current);
    if (!pointer.current) timer.current = setTimeout(() => void finish(), 230);
  }

  return <div className="thinking-dial" style={style} data-thinking={current || 'default'}>
    <div className="thinking-dial-caption">
      {stops.length > 1 ? <label htmlFor={inputId}>思考档位</label> : <span>思考档位</span>}
      <output htmlFor={stops.length > 1 ? inputId : undefined}>{readout}</output>
      <button type="button" className="thinking-reset" aria-label="恢复模型默认档位"
        title="恢复模型默认档位" disabled={disabled || busy} data-visible={!!selected}
        onClick={() => void onSelect(null)}><Icon name="refresh" size={15}/></button>
    </div>
    {stops.length > 1 ? <>
      <div className="thinking-dial-control">
        <div className="thinking-dial-track" aria-hidden="true">
          <div className="thinking-dial-fill"><i/><i/><i/></div>
        </div>
        <input id={inputId} type="range" min={0} max={sliderMax} step={1} value={position}
          aria-valuetext={readout} disabled={disabled} aria-disabled={busy || undefined}
          onPointerDown={() => { pointer.current = true; clearTimeout(timer.current); }}
          onPointerUp={() => { pointer.current = false; void finish(); }}
          onPointerCancel={() => { pointer.current = false; pending.current = undefined; setPreview(undefined); }}
          onChange={event => scrub(stops[Number(event.currentTarget.value)])}/>
      </div>
      <div className="thinking-dial-stops" aria-hidden="true">
        {stops.map((value, stop) => <span key={value} data-current={readout !== '默认' && position === stop}>
          {effortLabel(value)}
        </span>)}
      </div>
    </> : <button type="button" className="text-button" disabled={disabled || busy || selected === stops[0]}
      onClick={() => void onSelect(stops[0])}>{effortLabel(stops[0])}</button>}
  </div>;
}
