import { mountArcade, type ArcadeInstance } from './mountApp';

export * from './mountApp';

if (
  typeof document !== 'undefined' &&
  !(globalThis as { __ARCADE_DISABLE_AUTO_MOUNT__?: boolean }).__ARCADE_DISABLE_AUTO_MOUNT__
) {
  const defaultContainer = document.getElementById('app');
  if (defaultContainer) {
    const app = mountArcade(defaultContainer);
    (window as unknown as { __ARCADE_APP__?: ArcadeInstance }).__ARCADE_APP__ = app;
    app.ready.catch((err) => {
      console.error('Arcade bootstrap failed:', err);
    });
  }
}
