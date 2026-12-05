# Köksstäd

En enkel webbapp för kökets städrutiner och specialstäd. Personalen öppnar appen i sin egen telefon, loggar in med sin **personliga fyrsiffriga kod** och bockar av det som är gjort. Du som admin lägger upp rutiner och personal, och allt syns direkt hos alla.

- Ingen behöver något konto någonstans – bara sin kod.
- Fungerar i alla mobiler och datorer via webbläsaren och kan läggas på hemskärmen som en app.
- Ändringar syns live i allas telefoner.
- Historik över vem som gjort vad och när, som kan laddas ner som en fil för Excel (bra underlag för egenkontrollen).
- Inga externa tjänster eller beroenden: bara Node.js. All data ligger i en fil på din server.

## Så fungerar det

| Vy | Vem | Vad |
|---|---|---|
| **Idag** | Alla | Checklista med dagens rutiner. Försenade först, sedan dagens. Tryck på rutan för att bocka av, tryck på rutinen för instruktion. |
| **Rutiner** | Alla | Alla rutiner sorterade per zon, med instruktion och när de senast gjordes. |
| **Admin** | Admin | Lägg till, ändra, pausa och radera rutiner. Lägg upp personal och koder. Skicka meddelande till alla. Se statistik och ladda ner historik. |

Rutiner kan gälla **varje dag**, **vissa veckodagar**, **en dag i månaden** eller **ett enstaka datum**. En rutin som inte bockats av räknas som försenad tills nästa tillfälle.

## Publicera på Fly.io (så är repot uppsatt)

Repot innehåller allt som behövs för Fly.io: `fly.toml` (appen `koksstad-7bs4` i Stockholm, med en disk för datan) och en GitHub Action som publicerar appen automatiskt.

1. **Skapa en nyckel i Fly.io:** i Fly-dashboarden, välj din organisation (oftast *Personal*) i menyn och klicka **Tokens**. Skapa en ny token och kopiera hela texten, inklusive `FlyV1 ` i början.
2. **Lägg nyckeln i GitHub:** i repot på github.com, gå till **Settings → Secrets and variables → Actions → New repository secret**. Namn: `FLY_API_TOKEN`, värde: nyckeln.
3. **Publicera:** gå till fliken **Actions**, välj **Publicera på Fly.io** och klicka **Run workflow**. Efter några minuter ligger appen på **https://koksstad-7bs4.fly.dev**.
4. **Öppna adressen direkt** och skapa ditt admin-konto (se steg 3 nedan).

Heter din Fly-organisation något annat än `personal`: lägg till en *variabel* (inte secret) `FLY_ORG` med organisationens namn under samma meny i GitHub.

## Uppdateringar

- **Rutiner, personal och meddelanden** ändrar du när som helst under Admin i appen. Det syns direkt – ingen uppdatering behövs.
- **Ändringar i själva appen** (nya funktioner, ny design): när koden i grenen `main` på GitHub ändras körs testerna och appen publiceras om automatiskt på några minuter. All data ligger kvar på disken. Går testerna inte igenom publiceras ingenting, och den gamla versionen fortsätter att fungera.
- Under fliken **Actions** på GitHub ser du varje publicering och om den lyckades.

## Kom igång på en annan tjänst

Appen behöver ligga på en server som är nåbar från internet, så att personalens telefoner kommer åt den. Det enklaste är en molntjänst som kör Docker och har en **beständig disk** (så att datan inte försvinner vid omstart).

### Steg 1 – Lägg koden i ett GitHub-repo
Skapa ett privat repo på github.com och ladda upp alla filer i den här mappen.

### Steg 2 – Skapa tjänsten
Välj en tjänst som kan bygga från GitHub med en Dockerfile, till exempel Railway, Render eller Fly.io. Gemensamt för alla:

1. Skapa en ny tjänst/app från ditt GitHub-repo. Dockerfilen hittas automatiskt.
2. Lägg till en **volym/disk** och montera den på sökvägen **`/data`**. *Viktigt – annars försvinner datan vid varje omstart.*
3. Appen lyssnar på porten i miljövariabeln `PORT` (sätts oftast automatiskt av tjänsten, annars 3000).
4. Slå på en publik adress (de flesta tjänster ger en `https://…`-adress direkt). Du kan också koppla en egen domän, t.ex. `stad.dinrestaurang.se`.

Tjänster med beständig disk kostar oftast en liten summa per månad. Gratisnivåer saknar ofta disk eller somnar när ingen använder appen.

### Steg 3 – Skapa ditt admin-konto
Öppna adressen **direkt efter att appen startat**. Första gången visas *Välkommen till Köksstäd*: skriv ditt namn och välj din kod. Du blir admin. (Den som öppnar appen först blir admin – vänta därför inte med det här steget.)

### Steg 4 – Lägg upp personal och rutiner
Under **Admin → Personal → Ny person**: skriv namnet. En ledig kod föreslås automatiskt (tryck *Slumpa* för en ny). Koden visas när du sparar – ge den till personen. Varje kod är unik, så personen loggar in med bara koden.

Under **Admin → Rutiner → Ny rutin**: namn, zon, hur ofta, instruktion och medel.

### Steg 5 – Dela med personalen
Skicka adressen till personalen. Be dem lägga appen på hemskärmen:
- **iPhone:** öppna i Safari → Dela-knappen → *Lägg till på hemskärmen*.
- **Android:** öppna i Chrome → menyn (⋮) → *Lägg till på startskärmen* / *Installera app*.

## Egen server (VPS) i stället
Har du en egen Linux-server med Docker:

```sh
docker build -t koksstad .
docker run -d --name koksstad --restart unless-stopped -p 3000:3000 -v koksstad-data:/data koksstad
```

Lägg en webbserver med HTTPS framför (t.ex. Caddy: `stad.dinrestaurang.se { reverse_proxy localhost:3000 }`). Kör aldrig appen utan HTTPS på internet.

## Testa på din egen dator
Kräver Node.js 20 eller senare.

```sh
node server.js
```

Öppna sedan http://localhost:3000. Datan hamnar i mappen `data/`. Kör de automatiska testerna med `npm test`.

## Säkerhet
- Koderna sparas inte i klartext, utan som en hash med en hemlig nyckel (`data/secret.key`).
- Inloggningen spärras i 15 minuter efter 10 felaktiga försök från samma nätverk, och helt i en stund om det blir fler än 200 fel per timme totalt. Det gör det opraktiskt att gissa sig fram.
- Den som har loggat in förblir inloggad i 180 dagar på sin telefon. Får någon ny kod, eller tas bort, loggas hen ut direkt på alla enheter.
- Bara admin kan ändra rutiner, personal och meddelanden. Personal kan bara bocka av – och ångra sina egna avbockningar.
- En fyrsiffrig kod är bekväm men inte stark. Appen är gjord för städrutiner, inte för känsliga uppgifter.

## Säkerhetskopior
All data ligger i `/data/db.json` (eller `data/db.json` lokalt). Varje dag sparas en kopia i `/data/backups/` – de senaste 30 dagarna behålls. Ta gärna en egen kopia av `/data` ibland, eller ladda ner historiken från Admin.

**Återställa:** stoppa appen, kopiera en fil från `backups/` till `db.json` och starta igen.

## Inställningar (miljövariabler)
| Variabel | Standard | Betydelse |
|---|---|---|
| `PORT` | `3000` | Porten appen lyssnar på. |
| `DATA_DIR` | `./data` (i Docker: `/data`) | Var datan sparas. |
| `TZ` | `Europe/Stockholm` i Docker | Tidszon för datum i export och säkerhetskopior. |
| `SESSION_DAYS` | `180` | Hur länge man förblir inloggad. |
| `SECRET` | slumpas och sparas i `data/secret.key` | Nyckel för kodhashning. Byts den måste alla få nya koder. |
| `COOKIE_SECURE` | automatiskt | Sätt `1` för att alltid kräva HTTPS för inloggningskakan. |

## Filer
```
server.js        Servern (API, inloggning, live-uppdateringar, lagring)
public/          Appen som visas i webbläsaren
test/            Automatiska tester (npm test)
Dockerfile       För molntjänster och egen server
fly.toml         Inställningar för Fly.io
.github/         Automatisk publicering till Fly.io (GitHub Actions)
```

Typsnitten (Barlow) ligger med i appen och används under SIL Open Font License, se `public/fonts/OFL-LICENSE.txt`.
