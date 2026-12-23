-- Store the provider handoff separately from acceptance. No bearer links or provider responses.
ALTER TABLE member_invites ADD COLUMN delivery TEXT;
