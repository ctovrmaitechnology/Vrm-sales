ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS linkedin_status text,
  ADD COLUMN IF NOT EXISTS linkedin_connect_at timestamptz,
  ADD COLUMN IF NOT EXISTS linkedin_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS linkedin_message_at timestamptz;