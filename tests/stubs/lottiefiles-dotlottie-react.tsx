import { useEffect, type CSSProperties } from "react";

type Listener = () => void;

/** Den del av spelarinstansen som dossiern använder. */
export interface DotLottie {
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
}

interface DotLottieReactStubProps {
  src?: string;
  autoplay?: boolean;
  loop?: boolean;
  dotLottieRefCallback?: (instance: DotLottie | null) => void;
  style?: CSSProperties;
  className?: string;
}

const listeners = new Map<string, Set<Listener>>();

const instance: DotLottie = {
  addEventListener(type, listener) {
    const set = listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    listeners.set(type, set);
  },
  removeEventListener(type, listener) {
    listeners.get(type)?.delete(listener);
  },
};

/** Endast för tester: avfyra en spelarhändelse, t.ex. "loadError". */
export function emitDotLottieStubEvent(type: string): void {
  for (const listener of [...(listeners.get(type) ?? [])]) listener();
}

/** Inert stub: återger propsen som attribut. Själva uppspelningen testas inte här. */
export function DotLottieReact({ src, autoplay, loop, dotLottieRefCallback, style, className }: DotLottieReactStubProps) {
  useEffect(() => {
    dotLottieRefCallback?.(instance);
    return () => dotLottieRefCallback?.(null);
  }, [dotLottieRefCallback]);
  return (
    <canvas
      data-testid="dotlottie"
      data-src={src}
      data-autoplay={String(Boolean(autoplay))}
      data-loop={String(Boolean(loop))}
      style={style}
      className={className}
    />
  );
}
