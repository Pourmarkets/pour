import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { DocsView } from '@/components/docs/DocsView';
import { ALL_DOC_SECTIONS, getDocSectionBySlug } from '@/lib/docs';

export interface DocSectionPageProps {
  readonly params: Promise<{ readonly slug: string }>;
}

export function generateStaticParams(): Array<{ readonly slug: string }> {
  return ALL_DOC_SECTIONS.map((section) => ({ slug: section.slug }));
}

export async function generateMetadata({ params }: DocSectionPageProps): Promise<Metadata> {
  const { slug } = await params;
  const section = getDocSectionBySlug(slug);
  if (!section) {
    return {
      title: 'Docs',
      description:
        'Everything about launching, trading and getting paid on Pour, and exactly who can change what.',
    };
  }
  return {
    title: `${section.label} · Docs`,
    description: section.summary,
  };
}

export default async function DocSectionPage({ params }: DocSectionPageProps) {
  const { slug } = await params;
  const section = getDocSectionBySlug(slug);
  if (!section) {
    notFound();
  }

  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-6">
        <DocsView activeSlug={section.slug} />
      </div>
    </div>
  );
}
