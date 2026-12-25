import { NextRequest } from 'next/server';
import { paginaApp } from '@/lib/evidenciasRutas';

export const runtime = 'nodejs';

/** A project's own Evidencias app (every project but DPR, which keeps /api/evidencias/app). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  return paginaApp(req, (await params).slug);
}
