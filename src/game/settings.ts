import { DEFAULT_MODEL } from '../perception/nanoBanana.ts';

export interface Settings {
  apiKey: string;
  model: string;
  imageSize: '1K' | '2K';
}

const KEY = 'photoputt.settings';

export function loadSettings(): Settings {
  const base: Settings = { apiKey: '', model: DEFAULT_MODEL, imageSize: '1K' };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    return {
      apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
      model: typeof raw.model === 'string' && raw.model ? raw.model : base.model,
      imageSize: raw.imageSize === '2K' ? '2K' : '1K',
    };
  } catch {
    return base;
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage blocked: settings last for this visit only */
  }
}
