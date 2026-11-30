-- The deployment provisions these secrets in Vault. Cron uses UTC.
select cron.schedule(
  'liflow-weather-jma',
  '40 2,8,20 * * *',
  $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'liflow_weather_url'),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-weather-cron', (select decrypted_secret from vault.decrypted_secrets where name = 'liflow_weather_cron_token')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 120000
    );
  $job$
);
