// The member's ticket pages carry the server's secret link in their address. The dashboard's error reports and visit counts must
// never see it, so no page of the dashboard may move to one inside the app (a router link or a navigation, which the
// telemetry would follow); a link to it is a plain anchor, a full page load, and the page loads no telemetry. This reads
// the source of every page and component.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Does this source move to a member ticket page inside the app (a router link, or a navigation)? */
const movesInsideTheApp = (text) =>
  /<(Link|NavLink|Navigate)\b[^>]*support\//.test(text) || /navigate\([^)]*support\//.test(text);

describe('links to the member ticket pages', () => {
  it('the check sees a router link, a navigation and a redirect, and lets a plain anchor through', () => {
    expect(movesInsideTheApp('<Link to={`/support/${t}`}>x</Link>')).toBe(true);
    expect(movesInsideTheApp("<NavLink className='a' to={'/v2/support/' + t}>x</NavLink>")).toBe(true);
    expect(movesInsideTheApp('navigate(`/support/${token}/t/1`)')).toBe(true);
    expect(movesInsideTheApp('<Navigate to={`/support/${t}`} />')).toBe(true);
    expect(movesInsideTheApp('<a href={info.link} target="_blank" rel="noopener noreferrer">Open</a>')).toBe(
      false
    );
  });

  it('no page or component of the dashboard moves to one inside the app', () => {
    // `npm run test:v2` runs from the repo root, the editor's runner from web-v2/.
    const root = [join(process.cwd(), 'web-v2', 'src'), join(process.cwd(), 'src')].find((dir) =>
      existsSync(dir)
    );
    const files = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (name === '__tests__') continue;
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(jsx?|mjs)$/.test(name)) files.push(full);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(80);
    // The member pages themselves, and the API helpers they use, are the only places that speak of the ticket page.
    const own = /(Support|SupportChat|SupportShell|supportStream|supportImage|App|api)\.(jsx|js)$/;
    const offenders = files.filter(
      (file) => !own.test(file) && movesInsideTheApp(readFileSync(file, 'utf8'))
    );
    expect(offenders).toEqual([]);
  });
});
