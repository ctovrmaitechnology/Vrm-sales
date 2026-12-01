ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS linkedin_status text,
  ADD COLUMN IF NOT EXISTS linkedin_connect_at timestamptz,
  ADD COLUMN IF NOT EXISTS linkedin_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS linkedin_message_at timestamptz,
  ADD COLUMN IF NOT EXISTS country text;
CREATE INDEX IF NOT EXISTS idx_leads_country ON leads (country);

-- fill country for old leads from the phone number (only when it can be told for sure)
WITH p AS (
  SELECT id, coalesce(nullif(phone_number, ''), whatsapp_number, '') AS raw,
         regexp_replace(coalesce(nullif(phone_number, ''), whatsapp_number, ''), '\D', '', 'g') AS d
  FROM leads WHERE country IS NULL
)
UPDATE leads l SET country = CASE
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^(00)?971[0-9]{8,10}$' THEN 'United Arab Emirates'
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^65[0-9]{8}$'          THEN 'Singapore'
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^60[0-9]{8,10}$'       THEN 'Malaysia'
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^44[0-9]{9,10}$'       THEN 'United Kingdom'
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^61[0-9]{9}$'          THEN 'Australia'
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^63[0-9]{9,10}$'       THEN 'Philippines'
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^27[0-9]{9}$'          THEN 'South Africa'
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^353[0-9]{7,9}$'       THEN 'Ireland'
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^31[0-9]{9}$'          THEN 'Netherlands'
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^33[0-9]{9}$'          THEN 'France'
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^49[0-9]{10,11}$'      THEN 'Germany'
  WHEN p.raw ~ '^\s*(\+|00)' AND p.d ~ '^39[0-9]{9,10}$'       THEN 'Italy'
  WHEN p.d ~ '^[0-9]{10}$' OR p.d ~ '^91[0-9]{10}$'              THEN 'India'
END
FROM p WHERE l.id = p.id AND p.d <> '';

SELECT country, count(*) FROM leads GROUP BY 1 ORDER BY 2 DESC;   -- check