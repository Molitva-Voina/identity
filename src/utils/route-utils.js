function normalizeRoute(req) {
  if (req.route?.path && req.originalUrl) {
    let route = req.originalUrl.split('?')[0] || '/';
    for (const [name, value] of Object.entries(req.params ?? {})) {
      const encoded = encodeURIComponent(String(value));
      route = route.replace(`/${encoded}`, `/:${name}`).replace(`/${value}`, `/:${name}`);
    }
    return route.replace(/\/[0-9]+(?=\/|$)/g, '/:id').replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}(?=\/|$)/gi, '/:uuid');
  }

  if (req.route?.path) {
    return `${req.baseUrl ?? ''}${req.route.path}` || '/';
  }

  if (req.originalUrl) {
    return 'unmatched';
  }

  return (req.path ?? '/')
    .replace(/\/[0-9]+(?=\/|$)/g, '/:id')
    .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}(?=\/|$)/gi, '/:uuid');
}

module.exports = { normalizeRoute };
