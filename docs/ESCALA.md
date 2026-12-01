# Escala e funcionários

1. Em **Cadastros → Funcionários**, cadastre nome, setor e, se quiser, cargo/categoria, CPF e data de assinatura da carteira. Ativo/inativo determina a entrada em semanas novas. O cadastro não cria conta de acesso.
2. Em **Administração → Escala → Configurar escala**, ajuste o padrão da loja e as exceções por setor. Por padrão, segunda a sábado 07:00–19:00, domingo 07:00–13:00, 42h líquidas na semana, sem folga segunda e sábado e mínimo de uma pessoa por setor/hora. É possível ajustar o mínimo, as horas e os dias sem folga.
3. Em **Escala**, escolher uma data mostra de segunda a domingo. Sem escala salva, o sistema calcula automaticamente um rascunho a partir dos funcionários ativos e das regras. O rascunho não é salvo só por abrir ou consultar a tela.
4. Clique no dia da pessoa para mudar entrada, saída, pausa ou folga, e salve. O servidor impede folga nos dias barrados, valida intervalo e turno conforme o funcionamento e recalcula cobertura e horas. Setores com exceções também são conferidos mesmo quando estão sem funcionários. O celular mostra um dia por vez.
5. Uma semana salva conserva sua lista e regras. Não é modificada automaticamente se o cadastro ou as regras forem alterados. Para semanas ainda não salvas, alterações de regras concorrentes bloqueiam o salvamento de uma sugestão desatualizada.

## Planejamento e acesso

O rascunho distribui duas folgas nos dias permitidos e tenta atingir a jornada líquida indicada sem ultrapassar o funcionamento do setor. A cobertura pode ficar abaixo do mínimo, especialmente com equipes pequenas. A tela avisa sobre diferenças na carga semanal, dias acima de 8h líquidas e faixas sem efetivo suficiente, incluindo pausas. O resultado é para revisão operacional, não valida regras trabalhistas, convenções coletivas, feriados, descansos entre jornadas ou alternância de domingos entre semanas. Não é ponto ou folha.

Para colaboradores, ative **Escala** no perfil. Para enxergar **Funcionários**, também ative **Cadastros**. CPF e data da carteira só podem ser consultados/editados por quem tem papel de proprietário ou administrador, ficam em uma tabela privada e não trafegam no rascunho, listagens ou eventos Realtime. Só cadastre dados necessários; o CPF é opcional.

As migrações versionadas e o fluxo RPC preservam auditoria, isolamento por empresa, Realtime e concorrência. Rode `npm test`, `npm run test:db` e `npm run build` antes do deploy. Aplique ambas as migrações na ordem no banco autorizado e verifique permissões antes de publicar o frontend.
