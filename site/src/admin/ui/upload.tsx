/**
 * Cover images: resized in the browser (longest side ≤ 1600 px, WebP, under 1 MB), uploaded to a
 * one-time signed URL from the API, then the public URL goes in the form.
 */
import { useId, useState } from 'preact/hooks';
import { UPLOAD_MAX_BYTES } from '@shared/admin-contract.ts';
import { errorText } from '../format.ts';
import { services } from '../session.ts';
import { Button } from './core.tsx';

async function shrink(file: File, maxSide = 1600): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  for (const q of [0.86, 0.78, 0.68, 0.58]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', q));
    if (blob && blob.type === 'image/webp' && blob.size <= UPLOAD_MAX_BYTES) return blob;
    if (blob && blob.type !== 'image/webp') {
      // no WebP encoder (old Safari): JPEG instead
      const jpg = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', q));
      if (jpg && jpg.size <= UPLOAD_MAX_BYTES) return jpg;
    }
  }
  throw new Error('too_big');
}

export function ImageUpload({ label, value, onValue, folder, hint, aspect = '16 / 10' }: {
  label: string; value: string | null; onValue: (url: string | null) => void;
  folder: 'events' | 'venues' | 'banners' | 'formats'; hint?: string; aspect?: string;
}) {
  const id = useId();
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (!/^image\/(png|jpe?g|webp|heic|heif|avif)$/.test(file.type)) {
      setError('pick a JPEG, PNG or WebP image.');
      return;
    }
    try {
      setProgress(0);
      const blob = await shrink(file);
      const { api, backend } = services();
      const signed = await api.uploads.sign(folder, blob.type, blob.size);
      await backend.upload(signed.upload_url, blob, setProgress);
      onValue(signed.public_url);
    } catch (err) {
      setError((err as Error)?.message === 'too_big' ? 'that image is too detailed to fit in 1 MB. try a smaller one.' : errorText(err));
    } finally {
      setProgress(null);
    }
  };

  return (
    <div class="field upload">
      <span class="label-like" id={`${id}-l`}>{label}</span>
      <div class="upload-box" style={{ aspectRatio: aspect }}>
        {value ? <img src={value} alt="" class="upload-img" /> : <span class="upload-empty">no image — the category's cover is used</span>}
        {progress !== null ? (
          <span class="upload-progress" role="progressbar" aria-labelledby={`${id}-l`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
            <span style={{ width: `${Math.round(progress * 100)}%` }} />
          </span>
        ) : null}
      </div>
      <div class="upload-actions">
        <label class="btn btn-default btn-sm" for={id}>
          {value ? 'replace' : 'upload'}
        </label>
        <input
          id={id}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          class="sr-only"
          aria-describedby={`${id}-l`}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            void pick(f);
          }}
        />
        {value ? <Button size="sm" variant="ghost" onClick={() => onValue(null)}>remove</Button> : null}
      </div>
      {hint ? <p class="hint">{hint}</p> : null}
      {error ? <p class="field-error" role="alert">{error}</p> : null}
    </div>
  );
}
