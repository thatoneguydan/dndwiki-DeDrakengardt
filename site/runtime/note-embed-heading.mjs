const FIRST_LINE = /^(?:[ \t]*(?:\r\n|\n|\r))*([^\r\n]*)(?:\r\n|\n|\r|$)/;
const ATX_HEADING = /^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const headingKey = (title) => title.replace(/[*_\x60]/g, '').trim().toLocaleLowerCase('en-US');

export function embedHeadingLevel(before, after) {
  if (!/^(?:[ \t]+#+)?[ \t\r]*$/.test(after)) return null;
  return /^ {0,3}(#{1,6})[ \t]+$/.exec(before)?.[1].length ?? null;
}

export function embedHeadingTitle(selector) {
  const value = typeof selector === 'string' ? selector.trim() : '';
  return value.startsWith('^') ? '' : value.split('#').at(-1).trim();
}

export function omitLeadingEmbedHeading(markdown, expectedTitle = '') {
  const line = FIRST_LINE.exec(markdown);
  const heading = ATX_HEADING.exec(line?.[1] ?? '');
  if (!heading || (expectedTitle && headingKey(heading[1]) !== headingKey(expectedTitle))) return markdown;
  return markdown.slice(line[0].length);
}
