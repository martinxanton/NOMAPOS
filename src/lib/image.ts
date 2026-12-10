import { supabase } from '@/lib/supabase';

/**
 * Comprime una imagen en navegador a WebP (máx. 1024px) para reducir peso en Storage.
 */
export async function compressImageToWebP(file: File, maxDim = 1024, quality = 0.82): Promise<Blob> {
  if (typeof document === 'undefined') return file;
  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada'));
      el.src = bitmapUrl;
    });

    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/webp', quality)
    );
    return blob ?? file;
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

export async function uploadPrivateBusinessFile(params: {
  businessId: string;
  folder: 'products' | 'receipts' | 'expenses';
  entityId: string;
  file: File;
}): Promise<string> {
  const compressed = await compressImageToWebP(params.file);
  const ext = compressed.type === 'image/webp' ? 'webp' : 'jpg';
  const fileName = `${crypto.randomUUID()}.${ext}`;
  const path = `${params.businessId}/${params.folder}/${params.entityId}/${fileName}`;

  const { error } = await supabase.storage
    .from('business-files')
    .upload(path, compressed, { contentType: compressed.type || 'image/webp', upsert: false });

  if (error) throw error;
  return path;
}

export async function createSignedFileUrl(path: string, expiresSeconds = 300): Promise<string | null> {
  if (!path) return null;
  const { data, error } = await supabase.storage
    .from('business-files')
    .createSignedUrl(path, expiresSeconds);
  if (error) return null;
  return data?.signedUrl ?? null;
}
