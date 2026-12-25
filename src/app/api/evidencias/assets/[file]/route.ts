import { NextRequest } from 'next/server';
import { archivoApp } from '@/lib/evidenciasRutas';
import { PROYECTO_EVIDENCIAS_LEGADO } from '@/lib/projects';

export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ file: string }> }) {
  return archivoApp(req, PROYECTO_EVIDENCIAS_LEGADO, (await params).file);
}
