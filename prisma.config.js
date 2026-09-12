require('./src/config/load-env');
const { defineConfig } = require('prisma/config');

module.exports = defineConfig({
  schema: 'src/api/models',
  migrations: {
    path: 'src/api/models/migrations',
  },
});
