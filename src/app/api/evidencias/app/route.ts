import { NextRequest } from 'next/server';
import { paginaApp } from '@/lib/evidenciasRutas';
import { PROYECTO_EVIDENCIAS_LEGADO } from '@/lib/projects';

export const runtime = 'nodejs';

/** DPR Antofagasta's Evidencias app, at the address its phones already have. Other projects: /api/evidencias/p/<slug>/app. */
export function GET(req: NextRequest) {
  return paginaApp(req, PROYECTO_EVIDENCIAS_LEGADO);
}
