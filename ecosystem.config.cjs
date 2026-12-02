module.exports = {
  apps: [
    {
      name: 'push-api',
      script: 'src/index.js',
      instances: '1',
      exec_mode: 'fork',
      watch: false,
      kill_timeout: 125000,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
