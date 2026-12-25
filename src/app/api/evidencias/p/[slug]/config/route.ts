import { NextRequest } from 'next/server';
import { configApp } from '@/lib/evidenciasRutas';

export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  return configApp(req, (await params).slug);
}
