import { type Endpoint, expose, proxy, type ProxyMarked } from 'comlink';

/** How a worker of a WorkerPool makes each service it offers: called each time one is opened. */
export type ServiceFactories<S> = { [K in keyof S]: () => Promise<S[K]> };

/**
 * What a pool worker exposes: a service, made on demand and handed out as a proxy (WorkerPool
 * types it by name).
 */
export interface ServiceHost {
  open(name: string): Promise<ProxyMarked>;
}

/**
 * Serves `factories` from this worker. A service's module is best imported inside its factory,
 * so a worker loads (and instantiates the wasm of) only what is opened on it. `endpoint` is the
 * worker's own scope unless given.
 */
export function serve<S extends object>(factories: ServiceFactories<S>, endpoint?: Endpoint): void {
  const host: ServiceHost = {
    async open(name) {
      return proxy((await factories[name as keyof S]()) as object);
    },
  };
  expose(host, endpoint);
}
