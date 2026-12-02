import { escapeHtml, renderMarkdownToHtml } from './markdown-renderer-v2.mjs';
import { pageForRoute, routeForPage } from './navigation.mjs';
import { embedHeadingTitle, omitLeadingEmbedHeading } from './note-embed-heading.mjs';
import { PAGE_ID_RE } from './page-route.mjs';
import { visiblePageSegments } from './page-visibility.mjs';
import { guardPrivateAssetMarkup } from './private-asset-reader.mjs';
import { tablerIcon } from './tabler-icons.mjs';

const DETAILS = 'details[data-dndwiki-note-embed]';
const sectionName = (value) => value.replace(/[*_`]/g, '').trim().toLocaleLowerCase('en-US');

function noteSection(markdown, selector) {
  if (!selector) return markdown;
  const lines = markdown.split(/\r?\n/);
  const headings = [];
  let fence = null;
  for (const [index, line] of lines.entries()) {
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      const [, marker, rest] = delimiter;
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && !rest.trim()) fence = null;
      continue;
    }
    if (fence) continue;
    if (selector.startsWith('^') && line.trimEnd().endsWith(selector)) {
      const end = line.trimEnd().length - selector.length;
      if (end && !/\s/.test(line[end - 1])) continue;
      let start = index;
      while (start > 0 && lines[start - 1].trim() && !/^ {0,3}#{1,6}\s/.test(lines[start - 1])) start -= 1;
      return [...lines.slice(start, index), line.slice(0, end).trimEnd()].join('\n');
    }
    const match = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    if (match) headings.push({ index, level: match[1].length, name: sectionName(match[2]) });
  }
  if (selector.startsWith('^')) return null;
  const ancestry = [];
  const name = selector.split('#').map(sectionName).join('#');
  const start = headings.findIndex((heading) => {
    while (ancestry.length && ancestry.at(-1).level >= heading.level) ancestry.pop();
    ancestry.push(heading);
    return (name.includes('#') ? ancestry.map((item) => item.name).join('#') : heading.name) === name;
  });
  if (start < 0) return null;
  const heading = headings[start];
  const end = headings.slice(start + 1).find((item) => item.level <= heading.level);
  return lines.slice(heading.index + 1, end?.index).join('\n');
}

function visibleNoteSection(snapshot, perspective, pageId, selector, scopeId) {
  const page = pageForRoute(snapshot, perspective, pageId);
  if (page.status !== 'visible') return null;
  const headingTitle = embedHeadingTitle(selector);
  let body = page.markdown;
  if (scopeId) {
    const source = snapshot.pages.find((candidate) => candidate.pageId === pageId);
    const segments = visiblePageSegments(source, perspective).filter(({ embedScopeIds }) => embedScopeIds?.includes(scopeId));
    body = segments.map(({ markdown }) => markdown).join('');
    if (!body.trim()) return null;
    if (headingTitle) {
      body = segments.some(({ embedScopeRootIds }) => embedScopeRootIds !== undefined)
        ? segments.map(({ markdown, embedScopeRootIds }) =>
          embedScopeRootIds?.includes(scopeId) ? omitLeadingEmbedHeading(markdown) : markdown).join('')
        : omitLeadingEmbedHeading(body, headingTitle);
    }
  }
  let markdown;
  if (!scopeId) {
    markdown = noteSection(body, selector);
  } else if (selector.startsWith('^')) {
    const text = body.trimEnd();
    const start = text.length - selector.length;
    markdown = start > 0 && text.endsWith(selector) && /\s/.test(text[start - 1]) ? text.slice(0, start).trimEnd() : null;
  } else {
    markdown = body;
  }
  return markdown === null ? null : { title: headingTitle || page.title, markdown };
}

function renderWithEmbeds(snapshot, perspective, markdown, ancestors) {
  return renderMarkdownToHtml(markdown, {
    renderNoteEmbed(pageId, encodedSelector, encodedAlias, { open, scopeId, headingLevel }) {
      let selector, alias;
      try {
        selector = decodeURIComponent(encodedSelector);
        alias = decodeURIComponent(encodedAlias);
      } catch {
        return '';
      }
      const target = visibleNoteSection(snapshot, perspective, pageId, selector, scopeId);
      if (!target) return '';
      const title = escapeHtml(alias || target.title || 'Embedded note');
      const route = routeForPage(pageId, selector);
      if (ancestors.has(route)) {
        const tag = headingLevel ? `h${headingLevel}` : 'p';
        return `<${tag}><a href="${route}">${title}</a></${tag}>`;
      }
      const body = open ? renderWithEmbeds(snapshot, perspective, target.markdown, new Set(ancestors).add(route)) : '';
      const icon = tablerIcon('chevron-right');
      const scope = scopeId ? ` data-dndwiki-note-scope="${scopeId}"` : '';
      const label = `${icon}<span>${title}</span>`;
      const summary = headingLevel ? `<h${headingLevel} class="dndwiki-note-embed-heading">${label}</h${headingLevel}>` : label;
      return `<details class="dndwiki-note-embed" data-dndwiki-note-embed="${pageId}" data-dndwiki-note-selector="${escapeHtml(selector)}"${scope}${open ? ' open' : ''}>`
        + `<summary>${summary}</summary><div class="dndwiki-note-embed-body">${body}</div></details>`;
    },
  });
}

export function renderNoteMarkdown(snapshot, perspective, page) {
  const html = renderWithEmbeds(snapshot, perspective, page.markdown, new Set([page.route]));
  return guardPrivateAssetMarkup(html, snapshot.privateAssets);
}

export function mountNoteEmbeds(document, session) {
  const loaded = new WeakSet();
  const openEmbed = (event) => {
    const details = event.target;
    if (!details?.open || !details.matches?.(DETAILS) || loaded.has(details)) return;
    const article = details.closest('article[data-dndwiki-embed-root]');
    const body = details.querySelector(':scope > .dndwiki-note-embed-body');
    if (!article || !body || body.hasChildNodes()) return;
    const ancestors = new Set([article.dataset.dndwikiEmbedRoot]);
    for (let node = details; node; node = node.parentElement?.closest(DETAILS)) {
      if (!PAGE_ID_RE.test(node.dataset.dndwikiNoteEmbed)) return;
      ancestors.add(routeForPage(node.dataset.dndwikiNoteEmbed, node.dataset.dndwikiNoteSelector));
    }
    const { currentSnapshot: snapshot, perspective } = session;
    const { dndwikiNoteEmbed: pageId, dndwikiNoteSelector: selector, dndwikiNoteScope: scopeId } = details.dataset;
    const target = visibleNoteSection(snapshot, perspective, pageId, selector, scopeId);
    if (!target) return;
    body.innerHTML = guardPrivateAssetMarkup(renderWithEmbeds(snapshot, perspective, target.markdown, ancestors), snapshot.privateAssets);
    loaded.add(details);
  };
  document?.addEventListener?.('toggle', openEmbed, true);
  return () => document?.removeEventListener?.('toggle', openEmbed, true);
}
