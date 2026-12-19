import { useState } from 'react';
import type { DishPhoto } from './api/endpoints';
import { t } from './i18n';

/** A small photo next to a dish. The dish's own page has the source of a stand-in photo. */
export function DishThumb({ photo }: { photo?: Pick<DishPhoto, 'imageUrl' | 'illustration'> }) {
  const [failed, setFailed] = useState(false);
  // Not loaded yet: keep the space so the rows do not move.
  if (!photo) return <div className="dish-thumb" aria-hidden="true" />;
  const url = photo.imageUrl ?? photo.illustration?.url;
  if (!url || failed) return <div className="dish-thumb no-photo" aria-hidden="true">{t('No photo')}</div>;
  return (
    <div className="dish-thumb-frame" data-dish-photo={photo.imageUrl ? 'own' : photo.illustration?.kind}>
      <img className="dish-thumb" src={url} alt="" loading="lazy" decoding="async"
        referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      {!photo.imageUrl && <span className="dish-thumb-label">{t('Illustration')}</span>}
    </div>
  );
}
