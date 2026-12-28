-- Lets a file's owner copy a public link again. The address is encrypted with CREDENTIALS_KEY and bound to its
-- file and digest. Links made before this keep working with both columns empty until they expire or are replaced.
ALTER TABLE file_links ADD COLUMN iv TEXT;
ALTER TABLE file_links ADD COLUMN ciphertext TEXT;
