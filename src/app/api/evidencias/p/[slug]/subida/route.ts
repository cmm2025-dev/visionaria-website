import { NextRequest } from 'next/server';
import { subidaApp } from '@/lib/evidenciasRutas';

export const runtime = 'nodejs';

/** One-file upload links for a project's external field supervisors (src/lib/evidenciasRutas.ts). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  return subidaApp(req, (await params).slug);
}
