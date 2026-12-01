export const READING_ROOM_THEME = 'reading-room';

export function initialiseTheme() {
  document.documentElement.dataset.theme = READING_ROOM_THEME;
  try {
    const key = 'reading-room-theme';
    if (localStorage.getItem(key) !== READING_ROOM_THEME) localStorage.setItem(key, READING_ROOM_THEME);
  } catch { /* The interface also works when storage is unavailable. */ }
}
