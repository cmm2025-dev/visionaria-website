import { NextRequest } from 'next/server';
import { tokenDropbox } from '@/lib/evidenciasRutas';

export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  return tokenDropbox(req, (await params).slug);
}
