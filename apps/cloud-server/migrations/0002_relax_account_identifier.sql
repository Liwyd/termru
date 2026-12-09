-- Accounts may use a username instead of an email address, and usernames may
-- be as short as one character. The column stays `email` so that the wire
-- protocol and existing databases need no other change.

ALTER TABLE users DROP CONSTRAINT users_email_length;
ALTER TABLE users
    ADD CONSTRAINT users_email_length CHECK (length(email) BETWEEN 1 AND 254);
