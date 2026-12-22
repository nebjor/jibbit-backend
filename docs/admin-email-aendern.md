# Eigene Login-Adresse im Admin ändern

Einstellungen → Profil → «E-Mail-Adresse ändern»: neue Adresse und aktuelles Passwort eingeben. Danach mit der neuen
Adresse, dem alten Passwort und einem Code aus der App neu anmelden.

- Geht nur für das eigene Konto, und erst wenn die 2FA eingerichtet ist (`docs/admin-2fa.md`).
- Die Adresse steht an zwei Orten, `user.email` und `provider_identity.entity_id` (Anmeldung und «Passwort vergessen»).
  Der Workflow `aendere-admin-email` ändert beide oder keinen.
- Alle Sitzungen des Kontos enden, auch die eigene: Die Sperre der 2FA nimmt keine an, die älter ist als die letzte
  Änderung an der Anmeldung.
- Medusa lässt jede Adresse nur für eine Anmeldung zu, Kunden und Admins zusammen. Wer mit der Adresse schon ein
  Kundenkonto im Shop hat, muss eine andere nehmen oder zuerst das Kundenkonto umstellen
  (`docs/kunden-email-aendern.md`).
- Es geht keine Mail hinaus. Vor dem Abschicken die Adresse auf Tippfehler prüfen, «Passwort vergessen» geht dorthin.
- In der Authenticator-App steht weiterhin die alte Adresse. Das ist nur eine Beschriftung, die Codes stimmen.
- Höchstens 10 Versuche in 15 Minuten.
