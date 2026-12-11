import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import type { UnsplashCredit } from "./unsplash-stock-photos";
import { photoMatchesExclusion, stockPhotoOrder } from "./stock-photo-exclusions";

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
  tags: string;
  concepts: readonly RegExp[];
  incompatible: RegExp;
  setting: RegExp;
  incompatibleSetting: RegExp;
  dimensions: PhotoBox;
  reviewedCrops: readonly PhotoBox[];
  credit: OpenPhotoCredit;
};

// Each entry opts in after its source, reuse rights, actual subject and
// centered desktop/mobile crops have been checked.
const verifiedPhotos: readonly VerifiedPhoto[] = [{
  url: "https://upload.wikimedia.org/wikipedia/commons/3/3b/Chor_St._Martin_rehearsing_for_service_at_Maria_K%C3%B6nigin%2C_Niedernhausen.jpg",
  subject: "Körsångare med noter under en inomhusrepetition",
  tags: "indoor church choir rehearsal people singers adults sheet music",
  concepts: [
    uWordRegex("choirs?|choral|singers?|vocal ensemble|kör(?:en|er|erna|sång(?:are)?)?|sångare"),
    uWordRegex("rehears(?:al|als|ing)|practic(?:e|ing)|rep(?:etition(?:en|er|erna|srum(?:met)?)?)?|stämrep|övning(?:en|ar|arna)?"),
  ],
  incompatible: uWordRegex("concerts?|stage|audience|performance|konsert(?:en|er)?|scen(?:en)?|publik(?:en)?|framträdande"),
  setting: uWordRegex("indoor(?:s)?|church(?:es)?|sanctuary|inomhus(?:bild(?:er)?)?|kyrk(?:a|an|or|orna)|kyrkolokal(?:en)?"),
  incompatibleSetting: uWordRegex("outdoor(?:s)?|open air|park(?:en|er|erna)?|gardens?|outside|utomhus(?:bild(?:er)?)?|trädgård(?:en)?"),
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
  avoid: string,
  order: string,
  boxes: readonly PhotoBox[],
  /** Strike word for word like the order's own exclusions (`photoMatchesExclusion`). */
  excluded: readonly string[] = [],
) {
  // A named provider in the order takes precedence over the open-photo set.
  if (!subject || !order || uWordRegex("unsplash").test(order)) return undefined;
  const request = stockPhotoOrder(order);
  const slot = stockPhotoOrder(subject);
  const exclusions = [...slot.excluded, ...request.excluded, ...excluded];
  const requestedSetting = slot.positive + " " + request.positive;
  return verifiedPhotos.find((photo) => {
    if (photo.incompatible.test(slot.positive) || photo.incompatibleSetting.test(requestedSetting) ||
        [avoid, ...exclusions].some((clause) => photo.setting.test(clause)) ||
        photoMatchesExclusion(`${photo.subject} ${photo.tags}`, exclusions, false, { avoid, subject: slot.positive })) return false;
    if (!photo.concepts.every((concept) => concept.test(request.positive))) return false;
    if (!photo.concepts.some((concept) => concept.test(slot.positive))) return false;
    const ratios = photo.reviewedCrops.map(({ width, height }) => width / height);
    return boxes.every(({ width, height }) =>
      width <= photo.dimensions.width && height <= photo.dimensions.height &&
      width / height >= Math.min(...ratios) && width / height <= Math.max(...ratios));
  });
}
