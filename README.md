# Gör

En enkel webbapp för kökets städrutiner och specialstäd. Personalen öppnar appen i sin egen telefon, loggar in med sin **personliga fyrsiffriga kod** och bockar av det som är gjort. Du som admin lägger upp rutiner och personal, och allt syns direkt hos alla.

- Ingen behöver något konto någonstans – bara sin kod.
- Fungerar i alla mobiler och datorer via webbläsaren och kan läggas på hemskärmen som en app.
- Ändringar syns live i allas telefoner.
- Historik över vem som gjort vad och när, som kan laddas ner som en fil för Excel (bra underlag för egenkontrollen).
- Inga externa tjänster eller beroenden: bara Node.js. All data ligger i en fil på din server.

## Så fungerar det

| Vy | Vem | Vad |
|---|---|---|
| **Idag** | Alla | Checklista med dagens rutiner. Försenade först, sedan dagens. Tryck på rutan för att bocka av, tryck på rutinen för instruktion. Knappen med dubbelbock under listan bockar av alla dagens rutiner i ett tryck – försenade räknas inte med (kan ångras). Under listan kan alla lägga till en extra uppgift för idag – det står vem som la till den. Görs den inte blir den försenad, och dagen efter att den gjorts försvinner den. |
| **Prep** | Alla | Gemensam preplista. Tryck *Välj prep från listan* och bocka i det som ska göras (mängden går att ändra), eller skriv något eget. Alla kan bocka av och ta bort. Avbockat ligger kvar under *Klart idag* och försvinner nästa dag. |
| **Rutiner** | Alla | Alla rutiner sorterade per zon, med instruktion och när de senast gjordes. |
| **Temp** | Alla | Temperaturkontroll av kylar och frysar. Skriv in temperaturen och tryck Spara. Är den över gränsen får man skriva vilken åtgärd man gjort. |
| **Admin** | Admin | På dator och surfplatta visas allt som en översikt med delarna sida vid sida. Lägg till, ändra, pausa och radera rutiner. Sköt prep-listan (det personalen väljer från, med kategori och standardmängd – flera på en gång, en per rad). Lägg till och ta bort kylar och frysar och deras gränser. Lägg upp personal och koder. Skicka meddelande till alla. Se statistik och ladda ner historik. |

Varje kyl och frys har en **högsta tillåtna temperatur** (förvalt +8 °C för kyl och −18 °C för frys, går att ändra). Varje kyl och frys mäts **en gång om dagen** – när den är kollad och OK döljs inmatningen (med *Mät igen* går det ändå). Admin ser hur många av de senaste 30 dagarna varje kyl kollats. Fliken *Idag* påminner om kylar som inte kollats idag och om mätningar som var över gränsen. Hela temperaturloggen, med åtgärder, kan laddas ner för Excel under Admin.

Rutiner kan gälla **varje dag**, **vissa veckodagar**, **en dag i månaden** eller **ett enstaka datum**. En rutin som inte bockats av räknas som försenad tills nästa tillfälle.

## Publicera på Railway (så är repot uppsatt)

Railway bygger appen direkt från GitHub med repots `Dockerfile`.

1. **Skapa projektet:** i Railway, klicka **New Project → Deploy from GitHub repo** och välj det här repot. Första gången får du ge Railway tillgång till repot.
2. **Lägg till en volym** *(viktigt – annars försvinner all data vid varje uppdatering)*: högerklicka på en tom yta i projektvyn (eller tryck ⌘K / Ctrl+K) och välj **Volume**. Koppla den till tjänsten och ange sökvägen (mount path) **`/data`**. Appen hittar volymen själv. Saknas den visas en röd varning högst upp för admin, och då sparas ingenting permanent.
3. **Sätt porten:** öppna tjänsten → **Variables** → **New Variable**: `PORT` = `3000`.
4. **Skapa en adress:** tjänsten → **Settings → Networking → Generate Domain**. Ange port **3000** om du får frågan. Du får en adress som slutar på `.up.railway.app`.
5. **Öppna adressen direkt** och skapa ditt admin-konto (se steg 3 nedan).
6. *(Rekommenderas)* Tjänsten → **Settings** → slå på **Wait for CI**. Då publiceras en ny version bara om de automatiska testerna går igenom.

Ha bara **en** instans av tjänsten (inga replicas) – datan ligger på en volym som bara en instans kan använda.

## En kopia för service (eller fler appar)

Samma kod kan köras som flera helt separata appar – till exempel en för köket och en för servicepersonalen. Varje app har egen personal, egna koder, egna rutiner och egen data. Uppdateringar av koden går ut till alla på en gång.

1. I samma Railway-projekt: **+ Create → GitHub Repo** och välj det här repot igen. Det blir en ny tjänst bredvid den gamla.
2. Lägg till en **egen volym** på den nya tjänsten (högerklicka i projektvyn → **Volume**, koppla till den nya tjänsten, sökväg `/data`).
3. **Variables** på den nya tjänsten:
   - `PORT` = `3000`
   - `APP_NAME` = `Gör Service` (namnet som visas i appen)
   - `DISABLE` = `temp,prep` (stänger av fliken Temp och preplistan)
   - `APP_LANG` = `en` (appen på engelska – valfritt)
4. **Settings → Networking → Generate Domain**, port **3000**. Tryck **Deploy** om Railway visar ändringar som väntar.
5. Öppna den nya adressen direkt och skapa admin-kontot.

## Uppdateringar

- **Rutiner, personal och meddelanden** ändrar du när som helst under Admin i appen. Det syns direkt – ingen uppdatering behövs.
- **Ändringar i själva appen** (nya funktioner, ny design): när koden i grenen `main` på GitHub ändras bygger Railway om appen och publicerar den automatiskt på några minuter. All data ligger kvar på volymen. Appen kan vara nere en kort stund medan den startar om.
- Med **Wait for CI** påslaget väntar Railway på testerna (fliken **Actions** på GitHub). Går de inte igenom publiceras ingenting, och den gamla versionen fortsätter att fungera.
- Under **Deployments** i Railway ser du varje publicering och om den lyckades.

## Kom igång på en annan tjänst

Appen behöver ligga på en server som är nåbar från internet, så att personalens telefoner kommer åt den. Det enklaste är en molntjänst som kör Docker och har en **beständig disk** (så att datan inte försvinner vid omstart).

### Steg 1 – Lägg koden i ett GitHub-repo
Skapa ett privat repo på github.com och ladda upp alla filer i den här mappen.

### Steg 2 – Skapa tjänsten
Välj en tjänst som kan bygga från GitHub med en Dockerfile, till exempel Railway (se ovan), Render eller Fly.io. Gemensamt för alla:

1. Skapa en ny tjänst/app från ditt GitHub-repo. Dockerfilen hittas automatiskt.
2. Lägg till en **volym/disk** och montera den på sökvägen **`/data`**. *Viktigt – annars försvinner datan vid varje omstart.*
3. Appen lyssnar på porten i miljövariabeln `PORT` (sätts oftast automatiskt av tjänsten, annars 3000).
4. Slå på en publik adress (de flesta tjänster ger en `https://…`-adress direkt). Du kan också koppla en egen domän, t.ex. `stad.dinrestaurang.se`.

Tjänster med beständig disk kostar oftast en liten summa per månad. Gratisnivåer saknar ofta disk eller somnar när ingen använder appen.

### Steg 3 – Skapa ditt admin-konto
Öppna adressen **direkt efter att appen startat**. Första gången visas *Välkommen till Gör*: skriv ditt namn och välj din kod. Du blir admin. (Den som öppnar appen först blir admin – vänta därför inte med det här steget.)

### Steg 4 – Lägg upp personal och rutiner
Under **Admin → Personal → Ny person**: skriv namnet. En ledig kod föreslås automatiskt (tryck *Slumpa* för en ny). Koden visas när du sparar – ge den till personen. Varje kod är unik, så personen loggar in med bara koden.

Under **Admin → Rutiner → Ny rutin**: namn, zon, hur ofta, instruktion och medel.

Har du redan en veckolista kan du trycka **Importera** och klistra in den: en veckodag per rubrik (Måndag, Tisdag …) med rutinerna under. Rader under *Specialstäd:* hamnar i zonen Specialstäd, övriga i *Veckorutiner*. Text inom parentes blir instruktion, och samma rutin på flera dagar blir en rutin. Du ser en förhandsvisning innan något sparas, och rutiner som redan finns hoppas över.

### Steg 5 – Dela med personalen
Skicka adressen till personalen. Be dem lägga appen på hemskärmen:
- **iPhone:** öppna i Safari → Dela-knappen → *Lägg till på hemskärmen*.
- **Android:** öppna i Chrome → menyn (⋮) → *Lägg till på startskärmen* / *Installera app*.

## Egen server (VPS) i stället
Har du en egen Linux-server med Docker:

```sh
docker build -t gor .
docker run -d --name gor --restart unless-stopped -p 3000:3000 -v gor-data:/data gor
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

## Notiser

Admin kan skicka ett meddelande som en notis till allas telefoner – den syns även när appen är stängd.

- **Personalen slår på notiser** i rutan som visas överst under *Idag* (**Slå på notiser**). Telefonen frågar om lov, och en testnotis kommer direkt.
- **iPhone:** fungerar från iOS 16.4, och bara när appen ligger på hemskärmen och öppnas därifrån (Safari → Dela → *Lägg till på hemskärmen*). Appen visar en påminnelse om det.
- **Android/dator:** fungerar i Chrome, Edge, Firefox och Samsung Internet, direkt i webbläsaren eller som installerad app.
- **Skicka:** under **Admin → Meddelande till alla**, med *Skicka även som notis* ikryssat. Där syns också hur många som har notiser på. Notisen går till alla utom dig själv.
- Den som loggar ut slutar få notiser på den telefonen.

Notiserna går via telefonens egen push-tjänst (Google, Apple, Mozilla eller Microsoft), krypterade så att bara telefonen kan läsa dem. Inga konton eller nycklar behövs – appen skapar egna (`data/vapid.json`). Försvinner den filen måste alla slå på notiser igen.

## Glömt admin-koden?

- **Inloggad någonstans, eller finns det en annan admin?** Gå till **Admin → Personal → Ändra** och sätt en ny kod.
- **Utloggad överallt och enda admin?**
  1. I Railway: tjänsten → **Variables** → lägg till `ADMIN_RESET` med namn och ny kod, till exempel `Joseph:4821`. Tryck **Deploy** om Railway frågar.
  2. När appen har startat om loggar du in med den nya koden. Namnet matchas utan hänsyn till stora/små bokstäver. Finns inget konto med namnet skapas ett nytt admin-konto.
  3. **Ta bort variabeln `ADMIN_RESET`** igen – koden står annars kvar i klartext i Railway. Admin visar en påminnelse så länge den finns.

Samma namn och kod används bara en gång, så variabeln skriver inte över en kod du byter till senare. Under **Deploy Logs** i Railway står det om återställningen lyckades.

## Säkerhetskopior
All data ligger i `/data/db.json` (eller `data/db.json` lokalt). Varje dag sparas en kopia i `/data/backups/` – de senaste 30 dagarna behålls. Ta gärna en egen kopia av `/data` ibland, eller ladda ner historiken från Admin.

**Återställa:** stoppa appen, kopiera en fil från `backups/` till `db.json` och starta igen.

## Inställningar (miljövariabler)
| Variabel | Standard | Betydelse |
|---|---|---|
| `PORT` | `3000` | Porten appen lyssnar på. |
| `DATA_DIR` | `./data` (i Docker: `/data`) | Var datan sparas. På Railway används den kopplade volymen automatiskt. |
| `TZ` | `Europe/Stockholm` i Docker | Tidszon för datum i export och säkerhetskopior. |
| `SESSION_DAYS` | `180` | Hur länge man förblir inloggad. |
| `SECRET` | slumpas och sparas i `data/secret.key` | Nyckel för kodhashning. Byts den måste alla få nya koder. |
| `COOKIE_SECURE` | automatiskt | Sätt `1` för att alltid kräva HTTPS för inloggningskakan. |
| `APP_NAME` | `Gör` | Namnet som visas i appen, i fliken och på hemskärmen. |
| `DISABLE` | – | Delar som ska vara avstängda, kommaseparerat: `temp` (temperaturer), `prep` (preplistan). |
| `APP_LANG` | `sv` | `en` visar hela appen på engelska (texter, datum, felmeddelanden och historikfiler). Översättningarna finns i `public/i18n-en.js`. |
| `ADMIN_RESET` | – | Ger en person en ny kod och gör hen till admin, t.ex. `Joseph:4821`. Används en gång – ta bort variabeln efteråt. |

## Filer
```
server.js        Servern (API, inloggning, live-uppdateringar, lagring)
public/          Appen som visas i webbläsaren (sw.js tar emot notiser)
test/            Automatiska tester (npm test)
Dockerfile       För Railway, andra molntjänster och egen server
.github/         Kör testerna automatiskt vid varje ändring (GitHub Actions)
```

Typsnitten (Barlow) ligger med i appen och används under SIL Open Font License, se `public/fonts/OFL-LICENSE.txt`.
