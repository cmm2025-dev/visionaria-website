import { NextRequest } from 'next/server';
import { latidoApp } from '@/lib/evidenciasRutas';
import { PROYECTO_EVIDENCIAS_LEGADO } from '@/lib/projects';

export const runtime = 'nodejs';

export function POST(req: NextRequest) {
  return latidoApp(req, PROYECTO_EVIDENCIAS_LEGADO);
}
