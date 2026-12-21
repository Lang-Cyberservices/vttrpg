# SRD 5.1 (recorte)

Sistema de exemplo com layout de ficha e ações declarativas: atributos e modificadores, testes de resistência, perícias com proficiência, PV, dados de vida, descanso longo e uma ficha simples de criatura.

Só mecânicas e termos de jogo do SRD 5.1; nenhum texto descritivo de livro.

Tipos de item:

- `arma`, `arma_distancia` e `pocao` (PJ); `armadura`, `escudo` e `equipamento` (qualquer ator);
- `magia` (PJ, desde 0.1.3): círculo, escola, alcance, efeito (`dano`), teste de resistência e "soma o modificador de conjuração"; ações **Conjurar** (mensagem), **Ataque** (`1d20 + @ataque_magia`) e **Efeito** (`@_item.dano + @_item.soma_conj * @mod_conj`);
- `habilidade` (PJ e criatura): texto com ação **Usar**;
- `ataque_criatura` (criatura, desde 0.1.3): bônus de ataque e dano próprios, com ações **Ataque** e **Dano**.

O grupo **Magia** da ficha do PJ tem o modificador de conjuração (preenchido à mão), o ataque de magia (proficiência + modificador) e a CD (8 + ataque). Espaços de magia ainda não existem.

O pacote `packs/srd5-basico` traz criaturas, itens e magias prontas para este sistema.

## Atribuição (CC-BY-4.0)

This work includes material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License available at https://creativecommons.org/licenses/by/4.0/legalcode.
