import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import type { UnsplashCredit } from "./unsplash-stock-photos";

type OpenPhotoCredit = {
  name: string;
  source: string;
  license: string;
  licenseUrl: string;
};

export type StockPhotoCredit = UnsplashCredit | OpenPhotoCredit;

type PhotoBox = { width: number; height: number };
type VerifiedPhoto = {
  url: string;
  subject: string;
  concepts: readonly RegExp[];
  incompatible: RegExp;
  dimensions: PhotoBox;
  reviewedCrops: readonly PhotoBox[];
  credit: OpenPhotoCredit;
};

// Each entry opts in after its source, reuse rights, actual subject and
// centered desktop/mobile crops have been checked.
const verifiedPhotos: readonly VerifiedPhoto[] = [{
  url: "https://upload.wikimedia.org/wikipedia/commons/3/3b/Chor_St._Martin_rehearsing_for_service_at_Maria_K%C3%B6nigin%2C_Niedernhausen.jpg",
  subject: "Körsångare med noter under en inomhusrepetition",
  concepts: [
    uWordRegex("choirs?|choral|singers?|vocal ensemble|kör(?:en|er|erna|sång(?:are)?)?|sångare"),
    uWordRegex("rehears(?:al|als|ing)|practic(?:e|ing)|rep(?:etition(?:en|er|erna|srum(?:met)?)?)?|stämrep|övning(?:en|ar|arna)?"),
  ],
  incompatible: uWordRegex("concerts?|stage|audience|performance|konsert(?:en|er)?|scen(?:en)?|publik(?:en)?|framträdande"),
  dimensions: { width: 3816, height: 2890 },
  // The singers and scores are visible in centered crops at both extremes.
  reviewedCrops: [{ width: 1440, height: 900 }, { width: 375, height: 500 }],
  credit: {
    name: "Gerda Arendt",
    source: "https://commons.wikimedia.org/wiki/File:Chor_St._Martin_rehearsing_for_service_at_Maria_K%C3%B6nigin,_Niedernhausen.jpg",
    license: "CC0",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
  },
}];

export function matchingVerifiedStockPhoto(
  subject: string,
  order: string,
  boxes: readonly PhotoBox[],
) {
  // A named provider in the order takes precedence over the open-photo set.
  if (!subject || !order || uWordRegex("unsplash").test(order)) return undefined;
  return verifiedPhotos.find((photo) => {
    if (photo.incompatible.test(subject)) return false;
    if (!photo.concepts.every((concept) => concept.test(order))) return false;
    if (!photo.concepts.some((concept) => concept.test(subject))) return false;
    const ratios = photo.reviewedCrops.map(({ width, height }) => width / height);
    return boxes.every(({ width, height }) =>
      width <= photo.dimensions.width && height <= photo.dimensions.height &&
      width / height >= Math.min(...ratios) && width / height <= Math.max(...ratios));
  });
}
