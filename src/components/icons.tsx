import type { ReactNode } from 'react';

const icon = (body: ReactNode) =>
  function Icon() {
    return (
      <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {body}
      </svg>
    );
  };

export const MoveIcon = icon(<><path d="M7 16.5V3.5l7 2.6-7 2.6" /><ellipse cx="7" cy="16.5" rx="3.5" ry="1.2" /><path d="M13.5 12.5v5M11 15h5" /></>);
export const ShuffleIcon = icon(<><path d="M2.5 6h2.2c1.4 0 2.6.7 3.4 1.8l3.8 4.4c.8 1.1 2 1.8 3.4 1.8h2.2M2.5 14h2.2c1.4 0 2.6-.7 3.4-1.8M11.900 7.800C12.700 6.700 13.900 6 15.300 6h2.200" /><path d="M15.500 3.800 17.700 6l-2.200 2.200M15.500 11.800l2.200 2.200-2.200 2.200" /></>);
export const TuneIcon = icon(<><path d="M3 6h7M14 6h3M3 14h3M10 14h7" /><circle cx="12" cy="6" r="2" /><circle cx="8" cy="14" r="2" /></>);
export const SoundIcon = icon(<><path d="M3 8v4h2.800L10 15.500v-11L5.800 8z" /><path d="M13 7.500a3.500 3.500 0 0 1 0 5M15.300 5.200a6.800 6.800 0 0 1 0 9.600" /></>);
export const MuteIcon = icon(<><path d="M3 8v4h2.800L10 15.500v-11L5.800 8z" /><path d="m13.500 8 4 4M17.500 8l-4 4" /></>);
export const GearIcon = icon(<><path d="M8.72 4.45 L8.73 2.41 A7.7 7.7 0 0 1 11.27 2.41 L11.28 4.45 A5.7 5.7 0 0 1 13.02 5.17 L14.47 3.73 A7.7 7.7 0 0 1 16.27 5.53 L14.83 6.98 A5.7 5.7 0 0 1 15.55 8.72 L17.59 8.73 A7.7 7.7 0 0 1 17.59 11.27 L15.55 11.28 A5.7 5.7 0 0 1 14.83 13.02 L16.27 14.47 A7.7 7.7 0 0 1 14.47 16.27 L13.02 14.83 A5.7 5.7 0 0 1 11.28 15.55 L11.27 17.59 A7.7 7.7 0 0 1 8.73 17.59 L8.72 15.55 A5.7 5.7 0 0 1 6.98 14.83 L5.53 16.27 A7.7 7.7 0 0 1 3.73 14.47 L5.17 13.02 A5.7 5.7 0 0 1 4.45 11.28 L2.41 11.27 A7.7 7.7 0 0 1 2.41 8.73 L4.45 8.72 A5.7 5.7 0 0 1 5.17 6.98 L3.73 5.53 A7.7 7.7 0 0 1 5.53 3.73 L6.98 5.17 A5.7 5.7 0 0 1 8.72 4.45z" /><circle cx="10" cy="10" r="2.500" /></>);
export const CameraIcon = icon(<><path d="M3 7.500A1.500 1.500 0 0 1 4.500 6h1.600l1.100-1.700h5.600L13.900 6h1.600A1.500 1.500 0 0 1 17 7.500v7a1.500 1.500 0 0 1-1.500 1.500h-11A1.500 1.500 0 0 1 3 14.500z" /><circle cx="10" cy="10.800" r="2.800" /></>);
export const UndoIcon = icon(<><path d="M4 8h8a4.200 4.200 0 0 1 0 8.400H8" /><path d="M7 4.800 3.800 8 7 11.200" /></>);
export const RestartIcon = icon(<><path d="M15.800 8A6.200 6.200 0 1 0 16.200 11" /><path d="M16.200 4v4.200H12" /></>);
export const CloseIcon = icon(<path d="m5 5 10 10M15 5 5 15" />);
export const SplitIcon = icon(<><rect x="3" y="4" width="14" height="12" rx="2" /><path d="M10 2.500v15" /></>);
export const UploadIcon = icon(<><path d="M10 13V4M6.500 7.300 10 3.800l3.500 3.500" /><path d="M3.500 13v2A1.500 1.500 0 0 0 5 16.500h10a1.500 1.500 0 0 0 1.500-1.500v-2" /></>);
export const CheckIcon = icon(<path d="m4.500 10.500 3.500 3.500 7.500-8" />);
export const TrashIcon = icon(<path d="M4 6h12M8 6V4h4v2M5.500 6l.7 10h7.600l.7-10" />);
