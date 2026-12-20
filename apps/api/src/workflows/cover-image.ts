import {
  BadGatewayException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';

const inFlight = new Set<string>();
const nextCall = new Map<string, number>();
export async function generateCoverImage(
  description: string,
  companyId: string,
  occasion?: string,
) {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new ServiceUnavailableException('OPENAI_API_KEY konfiqurasiya edilməyib');
  const now = Date.now();
  if (inFlight.has(companyId) || (nextCall.get(companyId) ?? 0) > now)
    throw new HttpException(
      'Yeni üzlük sorğusu üçün 60 saniyə gözləyin',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  for (const [k, v] of nextCall) if (v <= now) nextCall.delete(k);
  inFlight.add(companyId);
  nextCall.set(companyId, now + 60000);
  try {
    const response = await fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.OPENAI_IMAGE_MODEL?.trim() || 'gpt-image-2.6-flare',
        prompt: [
          'Create original portrait A4-style artwork for an Azerbaijani grocery discount journal front cover. Keep visual interest at the edges and leave calm negative space in the middle for real title and dates. No letters, numbers, prices, logos, barcodes or watermarks: the website adds all actual text and product information separately. Produce a finished background, not a mockup of a book.',
          occasion ? `Occasion: ${occasion}.` : '',
          `Designer description (visual style and subject only): ${description}`,
        ]
          .filter(Boolean)
          .join('\n'),
        n: 1,
        size: '1024x1536',
        quality: 'medium',
        output_format: 'jpeg',
        output_compression: 80,
        background: 'opaque',
      }),
      signal: AbortSignal.timeout(75000),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403)
        throw new ServiceUnavailableException('OpenAI açarını və model icazələrini yoxlayın');
      if (response.status === 429)
        throw new HttpException(
          'OpenAI limitini və balansını yoxlayın',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      throw new BadGatewayException(
        'OpenAI üzlüyü yaratmadı. Təsviri və model konfiqurasiyasını yoxlayın.',
      );
    }
    const result = (await response.json()) as { data?: { b64_json?: string }[] };
    const image = result.data?.[0]?.b64_json;
    if (!image || image.length > 5_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image))
      throw new BadGatewayException('AI üzlük faylı düzgün deyil');
    const bytes = Buffer.from(image, 'base64');
    if (
      bytes.length < 4 ||
      bytes[0] !== 0xff ||
      bytes[1] !== 0xd8 ||
      bytes.at(-2) !== 0xff ||
      bytes.at(-1) !== 0xd9
    )
      throw new BadGatewayException('AI üzlük faylı JPEG deyil');
    return bytes;
  } catch (e) {
    if (e instanceof HttpException) throw e;
    throw new BadGatewayException('Üzlük yaratmaq mümkün olmadı; əvvəlki üzlük saxlanıldı.');
  } finally {
    inFlight.delete(companyId);
  }
}
