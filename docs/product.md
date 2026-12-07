# Axonity MCP, de connector naar Axonity Flow

> Voorstel uit bestaande documenten (README.md, docs/ en de issues van deze repo). Nog te bevestigen door Jonathan.

<!-- Dit is de visie op het product, in gewone woorden. Wat nog niet geweten is, staat bij Open vragen. -->

## Wat het is
Een MCP-server (Model Context Protocol) waarmee een agent van buiten Axonity, zoals Claude Code op je laptop, in een werkruimte van Axonity Flow kan lezen, ontwerpen, aanpassen en herstelbaar verwijderen: workflows, agents, tools, skills, policies, referentiedocumenten, output-schema's, prompt-snippets, methods, tabellen en meer. Het zijn dezelfde handelingen die het interne Builder-team heeft, behalve rechtstreeks publiceren. De connector draait lokaal en praat alleen via de publieke REST-API van Axonity, met een token voor één werkruimte. Dezelfde tools draaien ook binnen Axonity achter een eigen `/mcp`-ingang, voor wie zich aanmeldt met een persoonlijk token.

## Voor wie
Wie een werkruimte in Axonity opbouwt met een agent: een agent die vanuit een bedoeling een workflow ontwerpt, een tool schrijft, geheugen aan een agent koppelt en zijn eigen werk nakijkt. De issues noemen als voorbeelden een klant opzetten en de sandbox klaarzetten voor een test. Wat ze vandaag missen, zeggen de bronnen niet in het algemeen; een issue (#88) noemt wel dat wie een werkruimte via de MCP inricht, voor audiences, rollen en de instellingen van de kennisgraaf nog halverwege naar het scherm van Axonity moet.

## Succes
De bronnen beschrijven het doel, nog geen meetbaar getal: een agent van buiten kan een echte use case van begin tot eind opzetten, en kan niet buiten de vangrails stappen. Daarnaast: de connector kan niet achterop raken bij het platform zonder dat iemand het merkt, en elke route van het platform heeft een besluit (gedekt door een tool, of uitgesloten met een reden), wat een test bewaakt. Zie Open vragen.

## Wat er wel en niet bij hoort
Wel: ontwerpen en aanpassen van drafts; herstelbaar verwijderen en terugzetten; valideren en testen voor publicatie; runs starten en lezen; publicatie aanvragen, waarna een mens goedkeurt; lezen van de catalogus van geheimen zonder hun waarden; lokaal (stdio) en gehost bij Axonity (HTTP).
Niet: zelf publiceren (alleen een aanvraag tot publicatie); echte geheimen invullen of wijzigen (alleen plaatshouders); buiten de eigen tenant gaan; grote migraties waarbij veel entiteiten letterlijk worden overgezet (daarvoor dient de export en import van de configuratie); routes die de grens van de bevoegdheid overschrijden, zoals goedkeuren, service-tokens en deploys.

## Hoe we werken
Lintcommando: <het commando dat de code nakijkt op stijl, zoals `npm run lint`; laat dit staan als het project geen lint heeft>
Studio: https://claude.ai/artifact/1qVJcg8WnZbbwRHRTTnHsV#axonityai--axonity-mcp

## Open vragen
- Waaraan zie je over een paar maanden dat de connector werkt, iets wat je kunt meten? [open vraag: welk meetbaar succes geldt voor de MCP?]
- Klopt de omschrijving van de gebruikers? De bronnen spreken van "een externe agent" en "een bouwer", niet van wie die mensen zijn. [open vraag: bevestigt Jonathan "Voor wie", en wie zijn de gebruikers vandaag?]
- Het project heeft geen lintcommando in package.json, alleen typecheck en tests. [open vraag: komt er een lintcommando, en welk?]
- Wat met de platformroutes die nog geen besluit hebben (issue #79)? [open vraag: welke routes dekt de MCP, en welke sluit hij uit?]
- Hoe bewijst een release dat een nieuwe connectorversie past bij de build die echt bij een tenant draait (issue #145)? [open vraag: wordt `/api/v1/contract` publiek, of komt er een gate-token met alleen dat recht?]
