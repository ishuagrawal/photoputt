import { useState } from 'react';
import type { Settings } from '../game/settings.ts';
import { DEFAULT_MODEL } from '../perception/nanoBanana.ts';
import { Dialog } from './Dialog.tsx';

export function KeyField({ value, onChange, serverKey }: { value: string; onChange: (v: string) => void; serverKey: boolean }) {
  return (
    <label className="field">
      <span>Google AI Studio API key</span>
      <input
        type="password"
        name="gemini-key"
        autoComplete="off"
        spellCheck={false}
        placeholder={serverKey ? 'Using the key from this server' : 'Paste your key'}
        value={value}
        onChange={(e) => onChange(e.target.value.trim())}
      />
      <small>
        Saved in this browser only.{' '}
        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
          Get a key
        </a>
      </small>
    </label>
  );
}

export function SettingsDialog({ settings, serverKey, onSave, onClose }: { settings: Settings; serverKey: boolean; onSave: (s: Settings) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(settings);
  const [custom, setCustom] = useState(settings.model !== DEFAULT_MODEL);
  return (
    <Dialog title="Settings" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ ...draft, model: custom && draft.model.trim() ? draft.model.trim() : DEFAULT_MODEL });
          onClose();
        }}
      >
        <KeyField value={draft.apiKey} serverKey={serverKey} onChange={(apiKey) => setDraft({ ...draft, apiKey })} />
        <label className="field">
          <span>Model</span>
          <select value={custom ? 'custom' : DEFAULT_MODEL} onChange={(e) => setCustom(e.target.value === 'custom')}>
            <option value={DEFAULT_MODEL}>Nano Banana 3 ({DEFAULT_MODEL})</option>
            <option value="custom">Another Gemini image model</option>
          </select>
        </label>
        {custom && (
          <label className="field">
            <span>Model ID</span>
            <input type="text" spellCheck={false} autoComplete="off" value={draft.model === DEFAULT_MODEL ? '' : draft.model} placeholder="gemini-nano-banana-3" onChange={(e) => setDraft({ ...draft, model: e.target.value })} />
            <small>Depth, normal and material maps need a model with visual perception.</small>
          </label>
        )}
        <label className="field">
          <span>Scan detail</span>
          <select value={draft.imageSize} onChange={(e) => setDraft({ ...draft, imageSize: e.target.value === '2K' ? '2K' : '1K' })}>
            <option value="1K">1K, faster</option>
            <option value="2K">2K, sharper edges</option>
          </select>
        </label>
        <details className="keys">
          <summary>Keyboard controls</summary>
          <dl>
            <dt>Arrow keys</dt><dd>Aim and set power</dd>
            <dt>Space</dt><dd>Putt</dd>
            <dt>Esc</dt><dd>Cancel the shot</dd>
            <dt>Z</dt><dd>Undo putt</dd>
            <dt>R</dt><dd>Restart hole</dd>
            <dt>N</dt><dd>Next or new hole</dd>
            <dt>1 to 5</dt><dd>Switch lens</dd>
          </dl>
        </details>
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary">Save</button>
        </div>
      </form>
    </Dialog>
  );
}
