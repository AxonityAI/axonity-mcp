# Axonity MCP, de connector naar Axonity Flow

<!-- Dit is de visie op het product, in gewone woorden. Wat nog niet geweten is, staat bij Open vragen. -->

## Wat het is
Een MCP-server (Model Context Protocol) waarmee een agent van buiten Axonity, zoals Claude Code op je laptop, in een werkruimte van Axonity Flow kan lezen, ontwerpen, aanpassen en herstelbaar verwijderen: workflows, agents, tools, skills, policies, referentiedocumenten, output-schema's, prompt-snippets, methods, tabellen en meer. Het zijn dezelfde handelingen die het interne Builder-team heeft, behalve rechtstreeks publiceren. De connector draait lokaal en praat alleen via de publieke REST-API van Axonity, met een token voor één werkruimte. Dezelfde tools draaien ook binnen Axonity achter een eigen `/mcp`-ingang, voor wie zich aanmeldt met een persoonlijk token.

## Voor wie
Wie een werkruimte in Axonity opbouwt met een agent (bevestigd door Jonathan op 07/12): een agent die vanuit een bedoeling een workflow ontwerpt, een tool schrijft, geheugen aan een agent koppelt en zijn eigen werk nakijkt. De issues noemen als voorbeelden een klant opzetten en de sandbox klaarzetten voor een test. Wat ze vandaag missen, zeggen de bronnen niet in het algemeen; een issue (#88) noemt wel dat wie een werkruimte via de MCP inricht, voor audiences, rollen en de instellingen van de kennisgraaf nog halverwege naar het scherm van Axonity moet.

## Succes
De MCP werkt als klanten er workflows en kennis mee bouwen die echt draaien. We meten het in die termen: workflows die bij klanten draaien, automatisaties, interacties en kennisopbouw, telkens voor wat via de MCP gebouwd is.

## Wat er wel en niet bij hoort
Wel: ontwerpen en aanpassen van drafts; herstelbaar verwijderen en terugzetten; valideren en testen voor publicatie; runs starten en lezen; publicatie aanvragen, waarna een mens goedkeurt; lezen van de catalogus van geheimen zonder hun waarden; lokaal (stdio) en gehost bij Axonity (HTTP).
Niet: n.v.t., er zijn geen bewuste uitsluitingen.

## Hoe we werken
Lintcommando: beslist het team; zie issue #79 en #145.
Studio: https://claude.ai/artifact/1qVJcg8WnZbbwRHRTTnHsV#axonityai--axonity-mcp

## Open vragen
- Lintcommando, de platformroutes zonder besluit en het contract voor de release-gate: beslist het team; zie issue #79 en #145.
