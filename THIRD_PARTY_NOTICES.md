# Avisos de terceiros

Este arquivo lista o código de terceiros incorporado ao repositório, com a licença e o aviso de copyright de cada um. Dependências instaladas via npm não entram aqui: as licenças delas estão em `node_modules`.

O projeto como um todo é distribuído sob a **GNU Affero General Public License v3.0 ou posterior** (`LICENSE`). Os motivos estão em [`docs/adr/0002-licenca-e-motor-de-visao.md`](docs/adr/0002-licenca-e-motor-de-visao.md).

## PlanarAlly

- Repositório: https://github.com/Kruptein/PlanarAlly
- Versão de origem: branch `dev`, commit `8b929895a1279b53d1fdd436d5316e34db9ec612`
- Licença: MIT (texto completo abaixo)
- Uso: motor de visão do marco M4 (triangulação de Delaunay com restrições e expansão triangular).

Arquivos portados (cada um tem um cabeçalho apontando para a origem):

| Arquivo no vttrpg                 | Origem no PlanarAlly                                | Mudanças                                                                                  |
| --------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `packages/vision/src/pa/triag.ts` | `client/src/game/vision/triag.ts`                   | imports com extensão `.js`                                                                |
| `packages/vision/src/pa/tds.ts`   | `client/src/game/vision/tds.ts`                     | imports com extensão `.js`; `LocalId` vira `number`                                       |
| `packages/vision/src/pa/cdt.ts`   | `client/src/game/vision/cdt.ts`                     | imports com extensão `.js`; utilitários de `core/` vêm de `./math.js`                     |
| `packages/vision/src/pa/te.ts`    | `client/src/game/vision/te.ts`                      | recebe o `CDT` direto (sem `visionState`); sem desenho de depuração e sem o modo `behind` |
| `packages/vision/src/pa/math.ts`  | trechos de `client/src/core/math.ts` e `core/id.ts` | só `equalPoint`/`equalPoints` e o tipo `LocalId`                                          |

### Licença MIT do PlanarAlly

````
MIT License

Copyright (c) 2018 Darragh Van Tichelen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.```

## CGAL (Triangulation_2)

- Projeto: https://www.cgal.org
- Componentes: `Triangulation_2`, `Constrained_triangulation_2` e `Triangulation_data_structure_2`
- Copyright: (c) 1997-2010 INRIA Sophia-Antipolis (France); autores Mariette Yvinec e Jean-Daniel Boissonnat
- Licença: `GPL-3.0-or-later OR LicenseRef-Commercial` (usamos a opção GPL-3.0-or-later)

Os arquivos `triag.ts`, `tds.ts` e `cdt.ts` do PlanarAlly são traduções linha a linha desses cabeçalhos C++ do CGAL, e `te.ts` depende deles. Por isso o código portado é obra derivada de código GPL-3.0-or-later, e o projeto inteiro é distribuído sob AGPL-3.0-or-later, que é compatível com a GPL v3 (seção 13 de ambas).
````
