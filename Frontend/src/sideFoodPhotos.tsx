import { useState } from 'react';
import data from './sideFoodPhotos.json';
import { t } from './i18n';

/**
 * Ch.114 (user request): a photo for each side food. Openly licensed photos
 * from Wikimedia Commons, one per group of side foods (five kinds of milk share
 * one glass of milk), chosen and written by
 * ML/src/preprocessing/fetch_side_food_photos.py. A photo shows the food, not
 * the portion or the exact product, so it is always labelled as an illustration
 * and credited.
 */
export interface SideFoodPhoto {
  file: string;
  title: string;
  author: string;
  license: string;
  licenseUrl: string;
  pageUrl: string;
}

const PHOTOS = data.photos as Record<string, SideFoodPhoto>;
const FOODS = data.foods as Record<string, string>;

export function sideFoodPhoto(key: string): SideFoodPhoto | undefined {
  const group = FOODS[key];
  return group ? PHOTOS[group] : undefined;
}

/** Thumbnail like DishThumb (MealPlansPage), always labelled "Illustration". */
export function SideFoodThumb({ foodKey }: { foodKey: string }) {
  const [failed, setFailed] = useState(false);
  const photo = sideFoodPhoto(foodKey);
  if (!photo || failed) return <div className="dish-thumb no-photo" aria-hidden="true">{t('No photo')}</div>;
  return (
    <div className="dish-thumb-frame" data-side-photo={foodKey}>
      <img className="dish-thumb" src={photo.file} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      <span className="dish-thumb-label">{t('Illustration')}</span>
    </div>
  );
}

/** Credits of the photos of some side foods (each photo once), as the recipe page gives them. */
export function SideFoodPhotoCredits({ keys }: { keys: string[] }) {
  const photos = [...new Map(keys.flatMap((key) => {
    const photo = sideFoodPhoto(key);
    return photo ? [[photo.file, photo] as const] : [];
  })).values()];
  if (photos.length === 0) return null;
  return (
    <span className="side-food-credits" data-side-photo-credits>
      {/* Ch.115: short sentences, one per photo, instead of one long list joined by semicolons. */}
      {t('Photos show the kind of food, not this portion or product.')}
      {photos.map((photo) => (
        <span key={photo.file}>
          {' '}<a href={photo.pageUrl} rel="noreferrer">{photo.title}</a> {t('by')} {photo.author},{' '}
          {photo.licenseUrl ? <a href={photo.licenseUrl} rel="noreferrer license">{photo.license}</a> : photo.license}.
        </span>
      ))}
      {' '}{t('From Wikimedia Commons, cropped and resized.')}
    </span>
  );
}
