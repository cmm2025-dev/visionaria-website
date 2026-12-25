import { NextRequest } from 'next/server';
import { archivoApp } from '@/lib/evidenciasRutas';

export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string; file: string }> }) {
  const { slug, file } = await params;
  return archivoApp(req, slug, file);
}
