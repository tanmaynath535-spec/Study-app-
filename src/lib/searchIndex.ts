import type { Project, ProjectTopic, SearchHit, StudyFile, StudyPage } from '../types/models';

function buildSnippet(text: string, queryLower: string): string {
  const idx = text.toLowerCase().indexOf(queryLower);
  if (idx < 0) return text.slice(0, 90);
  const start = Math.max(0, idx - 24);
  const end = Math.min(text.length, idx + queryLower.length + 56);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ')}${suffix}`;
}

export function searchEverything(
  query: string,
  projects: Project[],
  topics: ProjectTopic[],
  files: StudyFile[],
  pages: StudyPage[]
): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const hits: SearchHit[] = [];
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const topicMap = new Map(topics.map((t) => [t.id, t]));
  const fileMap = new Map(files.map((f) => [f.id, f]));

  // 1. Projects
  for (const p of projects) {
    if (p.archived) continue;
    if (p.name.toLowerCase().includes(q)) {
      hits.push({
        id: `proj:${p.id}`,
        kind: 'project',
        title: p.name,
        subtitle: 'Project',
        projectId: p.id,
      });
    }
  }

  // 2. Topics
  for (const t of topics) {
    const proj = projectMap.get(t.projectId);
    if (!proj || proj.archived) continue;
    if (t.name.toLowerCase().includes(q)) {
      hits.push({
        id: `topic:${t.id}`,
        kind: 'topic',
        title: t.name,
        subtitle: `Topic · ${proj.name}`,
        projectId: proj.id,
      });
    }
  }

  // 3. File titles
  for (const f of files) {
    if (f.archived) continue;
    const proj = f.projectId ? projectMap.get(f.projectId) : null;
    const topic = f.topicId ? topicMap.get(f.topicId) : null;
    if (f.title.toLowerCase().includes(q)) {
      const kindLabel = f.kind === 'pdf' ? 'PDF' : f.kind === 'photo' ? 'Photo' : f.kind === 'scan' ? 'Scan' : 'Notebook';
      hits.push({
        id: `file:${f.id}`,
        kind: 'file',
        title: f.title,
        subtitle: [kindLabel, proj?.name ?? 'No subject', topic?.name].filter(Boolean).join(' · '),
        projectId: f.projectId,
        fileId: f.id,
        pageIndex: 0,
      });
    }
  }

  // 4. Page content: typed text, stickies, PDF text, OCR text
  const seenFilePages = new Set<string>();
  for (const page of pages) {
    const file = fileMap.get(page.fileId);
    if (!file || file.archived) continue;
    const proj = file.projectId ? projectMap.get(file.projectId) : null;
    const pageIndex = Math.max(0, file.pageIds.indexOf(page.id));

    const fragments: string[] = [];
    for (const el of page.elements) {
      if ((el.type === 'text' || el.type === 'sticky') && el.text.trim()) {
        fragments.push(el.text.trim());
      }
    }
    for (const ann of page.pdfAnnotations ?? []) {
      if (ann.text.trim()) fragments.push(ann.text.trim());
    }
    if (page.pdfTextContent?.trim()) fragments.push(page.pdfTextContent.trim());
    if (page.ocrText?.trim()) fragments.push(page.ocrText.trim());

    for (const text of fragments) {
      if (text.toLowerCase().includes(q)) {
        const key = `${file.id}:${page.id}`;
        if (!seenFilePages.has(key)) {
          seenFilePages.add(key);
          hits.push({
            id: `content:${key}`,
            kind: 'content',
            title: file.title,
            subtitle: `${proj?.name ?? 'No subject'} · Page ${pageIndex + 1}`,
            snippet: buildSnippet(text, q),
            projectId: file.projectId,
            fileId: file.id,
            pageIndex,
          });
        }
        break;
      }
    }
  }

  return hits.slice(0, 60);
}
