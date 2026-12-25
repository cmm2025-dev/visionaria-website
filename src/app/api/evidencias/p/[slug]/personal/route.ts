import { NextRequest } from 'next/server';
import { personalApp } from '@/lib/evidenciasRutas';

export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  return personalApp(req, (await params).slug);
}
