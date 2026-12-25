import { NextRequest } from 'next/server';
import { estadoLevantamiento } from '@/lib/evidenciasRutas';
import { PROYECTO_EVIDENCIAS_LEGADO } from '@/lib/projects';

export const runtime = 'nodejs';

export function GET(req: NextRequest) {
  return estadoLevantamiento(req, PROYECTO_EVIDENCIAS_LEGADO);
}
