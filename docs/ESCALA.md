# Escala e funcionários

1. Em **Cadastros → Funcionários**, cadastre nome, setor e, se quiser, função. Use Inativo para retirar a pessoa de novos rascunhos sem alterar escalas já salvas.
2. Em **Administração → Escala**, escolha uma data. A tela abre a semana de segunda a domingo.
3. Clique em **Gerar rascunho 5×2** para distribuir cinco dias de trabalho e dois de folga por pessoa na semana, ou preencha os turnos à mão. O rascunho fica salvo para revisão. Novos funcionários podem ser incluídos em uma semana existente sem sobrescrever a escala.
4. Defina o mínimo de pessoas por setor e salve. A conferência destaca dia, setor, horário e quantidade disponível, descontando os intervalos. Revise os avisos antes de usar o rascunho.

O modelo inicial usa funcionamento das 7h às 19h todos os dias e três turnos com pausas escalonadas. É um rascunho semanal de operação, sem otimização automática, ajuste de horário por dia, registro de ponto, validação trabalhista ou publicação para funcionários. Horários de pico diferentes, feriados, rotas de entrega e trocas entre setores exigem revisão do gestor.

O proprietário/admin vê Escala automaticamente após a migração. Para um colaborador, ative **Escala** no perfil; para enxergar **Funcionários** no menu, o perfil precisa de **Cadastros** também. O banco exige permissão Escala em ambos os recursos, além de vínculo ativo com a empresa. Cadastro de funcionários não cria login no sistema.

Os registros usam o fluxo existente de RPC, versões, auditoria e sinal Realtime. A escala guarda o nome e setor que foram vinculados à semana. A migração e os testes usam dados fictícios localmente; só aplique a migração no ambiente após revisão, antes de publicar o frontend.
