import { NextRequest } from 'next/server';
import { estadoLevantamiento } from '@/lib/evidenciasRutas';

export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  return estadoLevantamiento(req, (await params).slug);
}
