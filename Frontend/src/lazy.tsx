import { Component, ComponentType, ErrorInfo, lazy, LazyExoticComponent, ReactNode } from 'react';
import { t } from './i18n';

type Loader<M> = () => Promise<M>;
export type LazyPage = LazyExoticComponent<ComponentType> & { preload: () => Promise<unknown> };

/**
 * React.lazy for a named export, plus preload() so a nav link can start the
 * download on hover. The module promise is shared, so the browser fetches each
 * chunk once however many pages it holds.
 */
export function page<M extends Record<string, unknown>>(load: Loader<M>, name: keyof M & string): LazyPage {
  let pending: Promise<M> | null = null;
  const once = () => {
    pending ??= load().catch((error: unknown) => {
      pending = null; // allow a retry after a network failure
      throw error;
    });
    return pending;
  };
  const component = lazy(() => once().then((m) => ({ default: m[name] as ComponentType })));
  return Object.assign(component, { preload: once });
}

/**
 * A chunk that cannot be fetched: usually the app was redeployed while the tab
 * stayed open (index.html is no-cache, assets are hashed and old ones are gone)
 * or the network dropped. Chromium, Firefox and WebKit word it differently.
 */
export function isChunkLoadError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported|ChunkLoadError|Unable to preload CSS/i
    .test(text);
}

interface BoundaryProps { resetKey: string; children: ReactNode }
interface BoundaryState { error: unknown }

/** Catches render errors of one page (lazy chunk failures included) below the header. */
export class ChunkErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error };
  }

  componentDidUpdate(prev: BoundaryProps) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('Page failed to render', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const chunk = isChunkLoadError(error);
    return (
      <div className="error" role="alert">
        <p>
          {chunk
            ? t('This page could not be loaded. The network may have dropped or the app was just updated.')
            : t('This page failed to display.')}
        </p>
        <button type="button" onClick={() => window.location.reload()}>{t('Reload page')}</button>
      </div>
    );
  }
}
