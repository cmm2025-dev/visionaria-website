import { NextRequest } from 'next/server';
import { configApp } from '@/lib/evidenciasRutas';
import { PROYECTO_EVIDENCIAS_LEGADO } from '@/lib/projects';

export const runtime = 'nodejs';

export function GET(req: NextRequest) {
  return configApp(req, PROYECTO_EVIDENCIAS_LEGADO);
}
