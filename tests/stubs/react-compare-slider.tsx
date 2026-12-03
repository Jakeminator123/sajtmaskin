import type { CSSProperties, ImgHTMLAttributes, ReactNode } from "react";

interface CompareSliderStubProps {
  itemOne: ReactNode;
  itemTwo: ReactNode;
  position?: number;
  style?: CSSProperties;
}

export function ReactCompareSlider({ itemOne, itemTwo, position = 50, style }: CompareSliderStubProps) {
  return (
    <div data-testid="compare-slider" data-position={position} style={style}>
      <div data-testid="compare-item-one">{itemOne}</div>
      <div role="slider" tabIndex={0} aria-label="Dra för att jämföra" aria-valuenow={position} />
      <div data-testid="compare-item-two">{itemTwo}</div>
    </div>
  );
}

export function ReactCompareSliderImage(props: ImgHTMLAttributes<HTMLImageElement>) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img {...props} alt={props.alt ?? ""} />;
}
