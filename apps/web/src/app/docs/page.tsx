import type { Metadata } from 'next';
import { DocsView } from '@/components/docs/DocsView';
import { DEFAULT_DOC_SLUG } from '@/lib/docs';

export const metadata: Metadata = {
  title: 'How Pour works · Docs',
  description:
    'Everything about launching, trading and getting paid on Pour, and exactly who can change what.',
};

export default function DocsPage() {
  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-6">
        <DocsView activeSlug={DEFAULT_DOC_SLUG} />
      </div>
    </div>
  );
}
