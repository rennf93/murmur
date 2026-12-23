/* In the site's 404 page. Before the demo's worker is there (a first visit, a hard reload) its addresses are not files:
   they go to the demo's folder, which registers the worker and then opens the address asked for. */
{
  const at = location.pathname.indexOf('/demo/app/');
  if (at >= 0) {
    const root = at + '/demo/app/'.length;
    const wanted = location.pathname.slice(root) + location.search + location.hash;
    location.replace(location.pathname.slice(0, root) + '?to=' + encodeURIComponent(wanted));
  }
}
