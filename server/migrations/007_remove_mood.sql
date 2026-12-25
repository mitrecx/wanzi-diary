-- The mood field is retired; keep the column and API field empty for released clients.
UPDATE entries SET mood = '' WHERE mood <> '';
