import type { CSSProperties } from "react";

interface UseRiveStubParams {
  src?: string;
  artboard?: string;
  stateMachines?: string | string[];
  autoplay?: boolean;
  onLoadError?: () => void;
}

let lastParams: UseRiveStubParams | null = null;

/** Endast för tester: senaste parametrarna till `useRive`. */
export function readRiveStubParams(): UseRiveStubParams | null {
  return lastParams;
}

/** Inert stub: återger parametrarna som attribut. Rive-runtimen testas inte här. */
export function useRive(params: UseRiveStubParams) {
  lastParams = params;
  function RiveComponent({ style, className }: { style?: CSSProperties; className?: string }) {
    return (
      <canvas
        data-testid="rive"
        data-src={params.src}
        data-artboard={params.artboard}
        data-state-machines={String(params.stateMachines ?? "")}
        data-autoplay={String(Boolean(params.autoplay))}
        style={style}
        className={className}
      />
    );
  }
  return { rive: null, RiveComponent };
}
