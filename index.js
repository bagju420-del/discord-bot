const { Client, GatewayIntentBits, Collection, EmbedBuilder, PermissionsBitField, ChannelType } = require('discord.js');
const dotenv = require('dotenv');

// Загрузка переменных окружения
dotenv.config();

// Создание клиента с необходимыми интентами
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers
  ]
});

// Хранение активных игр (ключ — ID канала)
const activeGames = new Collection();

// Хранение таймеров случайных игр (ключ — ID канала)
const activeTimers = new Collection();

// Настройки по умолчанию
function createDefaultSettings() {
  return {
    targetWord: "привет",
    gameTime: 10, // минут
    bonusSeconds: 30, // секунд за правильный ответ
    timeoutDuration: 10, // минут
    allowMultipleGames: true,
    randomIntervalMin: 5, // минимальный интервал в минутах
    randomIntervalMax: 15, // максимальный интервал в минутах
    randomGameEnabled: true, // случайные игры включены по умолчанию
    targetUser: null, // фиксированный целевой пользователь
    targetChannelId: null, // конкретный канал для случайных игр (null — "общее"/"general")
    randomUsers: [], // список ID игроков для случайного выбора
    randomTargetEnabled: true, // случайно выбирать игрока из списка
    onlyTargetPlays: true, // в игре с целевым игроком отвечает только он
    timeoutOnMiss: false, // тайм-аут целевому игроку, если он не ответил до конца игры
    excludedUsers: [], // не выбираются случайно и не получают тайм-аут
    excludedRoles: [], // роли, чьи участники не выбираются и не получают тайм-аут
    excludedChannels: [] // каналы, в которых не запускаются случайные игры
  };
}

// Настройки бота
const botSettings = createDefaultSettings();

// Проверка прав администратора
function isAdmin(message) {
  return Boolean(message.member?.permissions?.has(PermissionsBitField.Flags.Administrator));
}

// Ответ об отсутствии прав
async function sendAccessDenied(message, action = 'выполнения действия') {
  const embed = new EmbedBuilder()
    .setTitle('Доступ запрещен')
    .setDescription(`У вас нет прав администратора для ${action}.`)
    .setColor('#FF6B6B');

  await message.reply({ embeds: [embed] });
}

// Разбор значений "да/нет"
function parseYesNo(value) {
  if (['да', 'yes', '1', 'вкл', 'on', 'true'].includes(value)) return true;
  if (['нет', 'no', '0', 'выкл', 'off', 'false'].includes(value)) return false;
  return null;
}

// Проверяем, что канал является текстовым каналом сервера
function isSuitableTextChannel(channel) {
  return Boolean(channel && channel.guild && channel.type === ChannelType.GuildText);
}

// Проверяем, может ли бот писать в канал
function botCanSendToChannel(channel) {
  const me = channel.guild?.members?.me;
  if (!me) return true;

  const permissions = channel.permissionsFor(me);
  if (!permissions) return false;

  return permissions.has(PermissionsBitField.Flags.ViewChannel)
    && permissions.has(PermissionsBitField.Flags.SendMessages);
}

// Отображение пользователя без пинга
function getUserDisplay(id) {
  const user = client.users?.cache?.get(id);
  if (!user) return `\`${id}\``;
  const name = user.tag || user.username || id;
  return `@${name} (\`${id}\`)`;
}

// Отображение роли
function getRoleDisplay(id) {
  for (const guild of client.guilds.cache.values()) {
    const role = guild.roles?.cache?.get(id);
    if (role) return `@${role.name} (\`${id}\`)`;
  }
  return `<@&${id}>`;
}

// Отображение канала
function getChannelDisplay(id) {
  const channel = client.channels.cache.get(id);
  return channel ? `#${channel.name} (\`${id}\`)` : `\`${id}\``;
}

// Извлечение ID из упоминаний или числовых ID
function parseIds(text, mentionRegex) {
  const ids = [];

  for (const token of text.split(/\s+/)) {
    if (!token) continue;

    const mention = token.match(mentionRegex);
    if (mention) {
      ids.push(mention[1]);
    } else if (/^\d+$/.test(token)) {
      ids.push(token);
    }
  }

  return [...new Set(ids)];
}

function parseUserIds(text) {
  return parseIds(text, /^<@!?(\d+)>$/);
}

function parseRoleIds(text) {
  return parseIds(text, /^<@&(\d+)>$/);
}

function parseChannelIds(text) {
  return parseIds(text, /^<#(\d+)>$/);
}

// Поиск текстового канала по ID (из кеша или через fetch)
async function resolveTextChannel(channelId) {
  let channel = client.channels.cache.get(channelId);

  if (!channel) {
    try {
      channel = await client.channels.fetch(channelId);
    } catch (error) {
      channel = null;
    }
  }

  return channel && isSuitableTextChannel(channel) ? channel : null;
}

// Проверяем, исключён ли участник (пользователь или его роль)
function isMemberExcluded(member) {
  if (!member) return false;
  if (botSettings.excludedUsers.includes(member.id)) return true;

  if (member.roles?.cache) {
    for (const roleId of member.roles.cache.keys()) {
      if (botSettings.excludedRoles.includes(roleId)) return true;
    }
  }

  return false;
}

// Случайный выбор целевого игрока из списка
async function pickRandomTargetUser(channel) {
  const guild = channel?.guild;
  if (!guild || botSettings.randomUsers.length === 0) return null;

  const candidates = [];

  for (const userId of botSettings.randomUsers) {
    if (botSettings.excludedUsers.includes(userId)) continue;

    let member = guild.members?.cache?.get(userId) ?? null;

    if (!member && typeof guild.members?.fetch === 'function') {
      try {
        member = await guild.members.fetch(userId);
      } catch (error) {
        member = null;
      }
    }

    if (!member) continue;
    if (member.user?.bot) continue;
    if (isMemberExcluded(member)) continue;
    if (typeof member.isCommunicationDisabled === 'function' && member.isCommunicationDisabled()) continue;

    candidates.push(member);
  }

  if (candidates.length === 0) return null;

  const selected = candidates[Math.floor(Math.random() * candidates.length)];
  return selected.id;
}

// Определяем целевого игрока для новой игры
async function resolveTargetUserForGame(channel) {
  if (botSettings.targetUser) {
    return { targetUser: botSettings.targetUser, randomSelection: false };
  }

  if (botSettings.randomTargetEnabled && botSettings.randomUsers.length > 0) {
    const targetUser = await pickRandomTargetUser(channel);
    return { targetUser, randomSelection: true };
  }

  return { targetUser: null, randomSelection: false };
}

// Проверяем, подходит ли канал для случайных игр
function isChannelEligibleForRandomGame(channel) {
  if (!isSuitableTextChannel(channel)) return false;
  if (!client.channels.cache.has(channel.id)) return false;
  if (botSettings.excludedChannels.includes(channel.id)) return false;
  if (!botCanSendToChannel(channel)) return false;

  if (botSettings.targetChannelId) {
    return channel.id === botSettings.targetChannelId;
  }

  // Если целевой канал не задан, используем только каналы "общее" или "general"
  const channelName = channel.name.toLowerCase();
  return channelName === 'общее' || channelName === 'general';
}

// Получаем список каналов, в которых должны запускаться случайные игры
function getRandomTargetChannels() {
  if (botSettings.targetChannelId) {
    const targetChannel = client.channels.cache.get(botSettings.targetChannelId);
    return targetChannel && isChannelEligibleForRandomGame(targetChannel) ? [targetChannel] : [];
  }

  const channels = [];

  for (const guild of client.guilds.cache.values()) {
    for (const channel of guild.channels.cache.values()) {
      if (isChannelEligibleForRandomGame(channel)) {
        channels.push(channel);
      }
    }
  }

  return channels;
}

// Создание данных новой игры
function createGame(channelId, { players = new Set(), targetUser = null } = {}) {
  const now = Date.now();

  return {
    channelId,
    startTime: now,
    endTime: now + botSettings.gameTime * 60000,
    players,
    timeoutDuration: botSettings.timeoutDuration * 60000,
    targetUser,
    targetAnswered: false,
    timer: null // ссылка на единый таймер раунда
  };
}

// Пересоздание единого таймера раунда для канала
function setRoundTimer(channelId) {
  const gameData = activeGames.get(channelId);
  if (!gameData) return;

  if (gameData.timer) {
    clearTimeout(gameData.timer);
    gameData.timer = null;
  }

  const delay = Math.max(0, gameData.endTime - Date.now());

  // Сохраняем ссылку на таймер в объекте игры, который лежит в activeGames
  gameData.timer = setTimeout(() => {
    endGame(channelId).catch((error) => {
      console.error(`Ошибка при завершении игры в канале ${channelId}:`, error);
    });
  }, delay);
}

// Остановка таймера раунда
function clearRoundTimer(channelId) {
  const gameData = activeGames.get(channelId);
  if (gameData?.timer) {
    clearTimeout(gameData.timer);
    gameData.timer = null;
  }
}

// Остановка всех таймеров случайных игр
function clearAllRandomTimers() {
  for (const [channelId, timer] of activeTimers) {
    clearTimeout(timer);
    activeTimers.delete(channelId);
  }
}

// Планирование случайной игры в канале
function scheduleRandomGame(channel) {
  if (!botSettings.randomGameEnabled) return;
  if (!isChannelEligibleForRandomGame(channel)) return;

  // На один канал — только один запланированный запуск
  if (activeTimers.has(channel.id)) {
    clearTimeout(activeTimers.get(channel.id));
    activeTimers.delete(channel.id);
  }

  const min = Math.max(1, botSettings.randomIntervalMin);
  const max = Math.max(min, botSettings.randomIntervalMax);
  const randomMinutes = Math.floor(Math.random() * (max - min + 1)) + min;

  const timer = setTimeout(() => {
    activeTimers.delete(channel.id);

    startRandomGame(channel).catch((error) => {
      console.error(`Ошибка запуска случайной игры в канале ${channel.id}:`, error);

      if (botSettings.randomGameEnabled && isChannelEligibleForRandomGame(channel)) {
        scheduleRandomGame(channel);
      }
    });
  }, randomMinutes * 60000);

  activeTimers.set(channel.id, timer);
  console.log(`Случайная игра в канале #${channel.name} запланирована через ${randomMinutes} мин.`);
}

// Запуск случайной игры
async function startRandomGame(channel) {
  if (!botSettings.randomGameEnabled) return;
  if (!isChannelEligibleForRandomGame(channel)) return;

  // Если в канале уже идёт игра, не прерываем её, а планируем следующую случайную игру
  if (activeGames.has(channel.id)) {
    scheduleRandomGame(channel);
    return;
  }

  const { targetUser, randomSelection } = await resolveTargetUserForGame(channel);

  if (randomSelection && !targetUser) {
    console.log(`Случайная игра в канале #${channel.name} пропущена: нет доступных игроков из списка.`);
    scheduleRandomGame(channel);
    return;
  }

  // Повторная проверка после await
  if (activeGames.has(channel.id)) {
    scheduleRandomGame(channel);
    return;
  }

  const gameData = createGame(channel.id, { players: new Set(), targetUser });
  activeGames.set(channel.id, gameData);
  setRoundTimer(channel.id);

  let description = `Случайная игра началась! Напишите слово "${botSettings.targetWord}" в этом чате.`;

  if (targetUser) {
    description += `\n\n${randomSelection ? 'Случайно выбранный игрок' : 'Эта игра предназначена для'}: <@${targetUser}>`;
    if (botSettings.onlyTargetPlays) description += '\nОтвечает только выбранный игрок.';
  }

  const embed = new EmbedBuilder()
    .setTitle('Случайная игра!')
    .setDescription(description)
    .setColor('#FF9800')
    .setTimestamp();

  try {
    await channel.send({ embeds: [embed] });
  } catch (error) {
    console.error(`Не удалось отправить сообщение о случайной игре в канал ${channel.id}:`, error);
    clearRoundTimer(channel.id);
    activeGames.delete(channel.id);

    if (botSettings.randomGameEnabled && isChannelEligibleForRandomGame(channel)) {
      scheduleRandomGame(channel);
    }
  }
}

// Запуск планировщика случайных игр для целевых каналов
function scheduleRandomGamesForTargetChannels() {
  if (!botSettings.randomGameEnabled) return;

  const channels = getRandomTargetChannels();

  if (channels.length === 0) {
    if (botSettings.targetChannelId) {
      console.log(`Целевой канал для случайных игр (${botSettings.targetChannelId}) не найден, исключён или недоступен.`);
    } else {
      console.log('Не найдено подходящих текстовых каналов "общее" или "general" для случайных игр.');
    }
    return;
  }

  for (const channel of channels) {
    scheduleRandomGame(channel);
  }
}

// Перезапуск планировщика случайных игр (например, после смены настроек)
function restartRandomSchedulers() {
  clearAllRandomTimers();

  if (botSettings.randomGameEnabled) {
    scheduleRandomGamesForTargetChannels();
  }
}

// Сброс настроек к значениям по умолчанию
function resetBotSettings() {
  Object.assign(botSettings, createDefaultSettings());
  restartRandomSchedulers();
}

// Выдача тайм-аута с проверкой прав, исключений и обработкой ошибок
async function applyTimeout(member, reason) {
  if (!member) {
    return { ok: false, text: 'Тайм-аут не выдан: участник не найден на сервере.' };
  }

  if (isMemberExcluded(member)) {
    return { ok: false, text: 'Тайм-аут не выдан: пользователь или его роль находится в исключениях.' };
  }

  const me = member.guild?.members?.me;

  if (!me || !me.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
    return { ok: false, text: 'Тайм-аут не выдан: у бота нет права «Управлять участниками с тайм-аутом».' };
  }

  if (!member.moderatable) {
    return { ok: false, text: 'Тайм-аут не выдан: у участника роль выше роли бота, он администратор или владелец сервера.' };
  }

  try {
    await member.timeout(botSettings.timeoutDuration * 60000, reason);
    return { ok: true, text: `Игроку выдан тайм-аут на ${botSettings.timeoutDuration} минут.` };
  } catch (error) {
    console.error('Не удалось выдать тайм-аут:', error);
    return { ok: false, text: `Тайм-аут не выдан: ${error.message || 'неизвестная ошибка'}` };
  }
}

// Завершение игры (reason: 'timeout' — время вышло, 'stopped' — остановлена администратором)
async function endGame(channelId, reason = 'timeout') {
  const gameData = activeGames.get(channelId);

  if (!gameData) return;

  // Останавливаем таймер и удаляем игру из активных
  if (gameData.timer) {
    clearTimeout(gameData.timer);
    gameData.timer = null;
  }
  activeGames.delete(channelId);

  let channel = client.channels.cache.get(channelId);

  if (!channel) {
    try {
      channel = await client.channels.fetch(channelId);
    } catch (error) {
      console.error(`Не удалось найти канал ${channelId} для завершения игры:`, error);
      return;
    }
  }

  if (!channel || !channel.isTextBased()) return;

  let extraDescription = '';

  // Тайм-аут целевому игроку, если он не ответил до конца игры
  if (reason === 'timeout' && gameData.targetUser && botSettings.timeoutOnMiss && !gameData.targetAnswered) {
    const guild = channel.guild;
    let member = guild?.members?.cache?.get(gameData.targetUser) ?? null;

    if (!member && typeof guild?.members?.fetch === 'function') {
      try {
        member = await guild.members.fetch(gameData.targetUser);
      } catch (error) {
        member = null;
      }
    }

    const timeoutResult = await applyTimeout(
      member,
      `Пропуск игры: не написал(а) слово "${botSettings.targetWord}" за отведённое время`
    );

    extraDescription = `\n\nЦелевой игрок <@${gameData.targetUser}> не ответил: ${timeoutResult.text}`;
  }

  const isStopped = reason === 'stopped';

  const embed = new EmbedBuilder()
    .setTitle(isStopped ? 'Игра остановлена!' : 'Игра завершена!')
    .setDescription(isStopped
      ? `Игра в канале ${channel.name} остановлена администратором.${extraDescription}`
      : `Время вышло! Игра в канале ${channel.name} завершена.${extraDescription}`)
    .setColor('#FF6B6B')
    .setTimestamp();

  try {
    await channel.send({ embeds: [embed] });
  } catch (error) {
    console.error(`Не удалось отправить сообщение о завершении игры в канал ${channelId}:`, error);
  }

  // Если включена случайная игра, планируем следующую
  if (botSettings.randomGameEnabled) {
    scheduleRandomGame(channel);
  }
}

// Начало игры по команде !играть
async function startGame(message) {
  const channel = message.channel;

  // Проверяем, есть ли уже активная игра в этом канале
  if (activeGames.has(channel.id) && !botSettings.allowMultipleGames) {
    const existingGame = activeGames.get(channel.id);
    const timeLeft = Math.max(0, Math.ceil((existingGame.endTime - Date.now()) / 60000));

    const embed = new EmbedBuilder()
      .setTitle('Игра уже запущена!')
      .setDescription(`Игра уже активна в этом канале. Осталось времени: ${timeLeft} минут`)
      .setColor('#FF6B6B');

    await message.reply({ embeds: [embed] });
    return;
  }

  // Если указан фиксированный целевой пользователь, начать игру может только он
  if (botSettings.targetUser && message.author.id !== botSettings.targetUser) {
    const embed = new EmbedBuilder()
      .setTitle('Игра для другого пользователя')
      .setDescription(`Эта игра предназначена для пользователя <@${botSettings.targetUser}>`)
      .setColor('#FF6B6B');

    await message.reply({ embeds: [embed] });
    return;
  }

  const { targetUser, randomSelection } = await resolveTargetUserForGame(channel);

  if (randomSelection && !targetUser) {
    const embed = new EmbedBuilder()
      .setTitle('Нет доступных игроков')
      .setDescription('Случайный выбор игрока включён, но в списке нет доступных участников на сервере. Проверьте `!список` и `!исключения`.')
      .setColor('#FF6B6B');

    await message.reply({ embeds: [embed] });
    return;
  }

  // Если в канале уже была игра (разрешены множественные игры), останавливаем её таймер
  if (activeGames.has(channel.id)) {
    clearRoundTimer(channel.id);
    activeGames.delete(channel.id);
  }

  // Создаем новую игру
  const gameData = createGame(channel.id, { players: new Set([message.author.id]), targetUser });
  activeGames.set(channel.id, gameData);

  // Создаем единый таймер раунда
  setRoundTimer(channel.id);

  // Отправляем сообщение о начале игры
  let description = `Игра началась! Чтобы выиграть, напишите слово "${botSettings.targetWord}" в этом чате до окончания времени.\n\nВремя: ${botSettings.gameTime} минут`;

  if (targetUser) {
    description += `\n\n${randomSelection ? 'Случайно выбранный игрок' : 'Эта игра предназначена для'}: <@${targetUser}>`;
    if (botSettings.onlyTargetPlays) description += '\nОтвечает только выбранный игрок.';
  }

  const embed = new EmbedBuilder()
    .setTitle('Новая игра!')
    .setDescription(description)
    .setColor('#4CAF50')
    .setTimestamp();

  await message.reply({ embeds: [embed] });
}

// Обработка правильного слова
async function handleCorrectWord(message, gameData) {
  // Проверяем, является ли игрок участником игры
  if (!gameData.players.has(message.author.id)) {
    gameData.players.add(message.author.id);
  }

  // Отмечаем, что целевой игрок ответил правильно
  if (gameData.targetUser && message.author.id === gameData.targetUser) {
    gameData.targetAnswered = true;
  }

  // Добавляем бонусное время за правильный ответ
  const bonusSeconds = Math.max(0, botSettings.bonusSeconds);
  if (bonusSeconds > 0) {
    gameData.endTime += bonusSeconds * 1000;
  }

  // Обновляем существующий таймер раунда, а не создаём независимый setTimeout
  setRoundTimer(message.channel.id);

  const timeLeft = Math.max(0, Math.ceil((gameData.endTime - Date.now()) / 60000));
  const bonusText = bonusSeconds > 0 ? `\nБонус: +${bonusSeconds} секунд к раунду` : '';

  const embed = new EmbedBuilder()
    .setTitle('Правильно!')
    .setDescription(`${message.author.tag} написал(а) слово "${botSettings.targetWord}" правильно!\n\nОсталось времени: ${timeLeft} минут${bonusText}`)
    .setColor('#4CAF50');

  await message.reply({ embeds: [embed] });
}

// Обработка неправильного слова
async function handleIncorrectWord(message, gameData) {
  const timeLeft = Math.max(0, Math.ceil((gameData.endTime - Date.now()) / 60000));
  const timeoutResult = await applyTimeout(
    message.member,
    `Неправильное слово во время игры (нужно было написать "${botSettings.targetWord}")`
  );

  const embed = new EmbedBuilder()
    .setTitle('Неправильное слово!')
    .setDescription(`${message.author.tag} написал(а) неправильное слово. Попробуйте снова!\n\n${timeoutResult.text}\n\nОсталось времени: ${timeLeft} минут`)
    .setColor('#FF6B6B');

  await message.reply({ embeds: [embed] });
}

// Команда для проверки статуса игры
async function showStatus(message) {
  const channel = message.channel;

  if (activeGames.has(channel.id)) {
    const gameData = activeGames.get(channel.id);
    const timeLeft = Math.max(0, Math.ceil((gameData.endTime - Date.now()) / 60000));
    const targetText = gameData.targetUser ? `<@${gameData.targetUser}>` : 'Для всех игроков';
    const modeText = gameData.targetUser && botSettings.onlyTargetPlays
      ? 'Отвечает только целевой игрок'
      : 'Отвечают все игроки';

    const embed = new EmbedBuilder()
      .setTitle('Статус игры')
      .setDescription(`Игра активна в этом канале.\n\nОсталось времени: ${timeLeft} минут\nКоличество игроков: ${gameData.players.size}\nЦелевой игрок: ${targetText}\nРежим: ${modeText}`)
      .setColor('#2196F3');

    await message.reply({ embeds: [embed] });
  } else {
    const embed = new EmbedBuilder()
      .setTitle('Нет активной игры')
      .setDescription('В этом канале нет активной игры.')
      .setColor('#FF6B6B');

    await message.reply({ embeds: [embed] });
  }
}

// Команда для получения помощи
async function showHelp(message) {
  const embed = new EmbedBuilder()
    .setTitle('Помощь по боту')
    .setDescription('**Основные команды:**\n\n`!играть` - Начать новую игру\n`!статус` - Проверить статус игры\n`!помощь` - Показать это сообщение\n\n**Команды администратора:**\n\n`!настройки` - Показать все текущие настройки\n`!настроить <параметр> <значение>` - Изменить настройку\n`!список` - Показать список игроков для случайного выбора\n`!исключения` - Показать список исключений\n`!рандом` - Проверить случайный выбор игрока из списка\n`!стоп` - Остановить игру в текущем канале\n`!сброс` - Сбросить все настройки к значениям по умолчанию\n\n**Примеры:**\n\n`!настроить канал #общее` - Указать канал для случайных игр\n`!настроить список добавить @user1 @user2` - Добавить игроков в список\n`!настроить выбор да` - Включить случайный выбор игрока\n`!настроить исключить роль @admin` - Исключить роль из выбора и тайм-аутов\n`!настроить пользователь нет` - Сбросить фиксированного пользователя')
    .setColor('#2196F3');

  await message.reply({ embeds: [embed] });
}

// Текст со списком игроков для случайного выбора
function buildRandomUsersText() {
  const list = botSettings.randomUsers;
  const selectionText = botSettings.randomTargetEnabled ? 'Включён' : 'Выключен';

  let text = `**Случайный выбор игрока:** ${selectionText}\n**Список игроков (${list.length}):**`;

  if (list.length === 0) {
    text += '\nСписок пуст. Добавьте игроков: `!настроить список добавить @user`';
  } else {
    text += '\n' + list.map((id, index) => {
      const excluded = botSettings.excludedUsers.includes(id) ? ' — исключён' : '';
      return `${index + 1}. ${getUserDisplay(id)}${excluded}`;
    }).join('\n');
  }

  return text;
}

// Команда !список
async function showRandomUsers(message) {
  if (!isAdmin(message)) {
    await sendAccessDenied(message, 'просмотра списка игроков');
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle('Список игроков')
    .setDescription(buildRandomUsersText())
    .setColor('#2196F3');

  await message.reply({ embeds: [embed] });
}

// Текст со всеми исключениями
function buildExclusionsText() {
  const users = botSettings.excludedUsers;
  const roles = botSettings.excludedRoles;
  const channels = botSettings.excludedChannels;

  return [
    `**Исключённые пользователи (${users.length}):**`,
    users.length ? users.map(getUserDisplay).join(', ') : 'Нет',
    '',
    `**Исключённые роли (${roles.length}):**`,
    roles.length ? roles.map(getRoleDisplay).join(', ') : 'Нет',
    '',
    `**Исключённые каналы (${channels.length}):**`,
    channels.length ? channels.map(getChannelDisplay).join(', ') : 'Нет',
    '',
    'Исключённые пользователи и роли не выбираются случайно и не получают тайм-аут.',
    'В исключённых каналах не запускаются случайные игры.'
  ].join('\n');
}

// Команда !исключения
async function showExclusions(message) {
  if (!isAdmin(message)) {
    await sendAccessDenied(message, 'просмотра исключений');
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle('Исключения')
    .setDescription(buildExclusionsText())
    .setColor('#2196F3');

  await message.reply({ embeds: [embed] });
}

// Команда !рандом — проверка случайного выбора игрока
async function showRandomPlayer(message) {
  if (!isAdmin(message)) {
    await sendAccessDenied(message, 'случайного выбора игрока');
    return;
  }

  if (!botSettings.randomTargetEnabled) {
    const embed = new EmbedBuilder()
      .setTitle('Случайный выбор выключен')
      .setDescription('Случайный выбор игрока из списка выключен. Включить: `!настроить выбор да`')
      .setColor('#FF9800');

    await message.reply({ embeds: [embed] });
    return;
  }

  if (botSettings.randomUsers.length === 0) {
    const embed = new EmbedBuilder()
      .setTitle('Список игроков пуст')
      .setDescription('Добавьте игроков: `!настроить список добавить @user`')
      .setColor('#FF9800');

    await message.reply({ embeds: [embed] });
    return;
  }

  const targetUser = await pickRandomTargetUser(message.channel);

  if (!targetUser) {
    const embed = new EmbedBuilder()
      .setTitle('Нет доступных игроков')
      .setDescription('Все игроки из списка исключены, отсутствуют на сервере или находятся в тайм-ауте.')
      .setColor('#FF6B6B');

    await message.reply({ embeds: [embed] });
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle('Случайный игрок')
    .setDescription(`Выбран игрок: ${getUserDisplay(targetUser)}`)
    .setColor('#FF9800');

  await message.reply({ embeds: [embed] });
}

// Команда для просмотра настроек
async function showSettings(message) {
  if (!isAdmin(message)) {
    await sendAccessDenied(message, 'просмотра настроек');
    return;
  }

  const targetUserText = botSettings.targetUser
    ? `<@${botSettings.targetUser}>`
    : 'Не указан (случайный выбор или все игроки)';
  const targetChannelText = botSettings.targetChannelId
    ? `<#${botSettings.targetChannelId}>`
    : 'Не указан (каналы "общее" / "general")';

  const embed = new EmbedBuilder()
    .setTitle('Настройки бота')
    .setDescription(`**Текущие настройки бота:**\n\n• Целевое слово: ${botSettings.targetWord}\n• Время игры: ${botSettings.gameTime} минут\n• Бонус за правильный ответ: ${botSettings.bonusSeconds} секунд\n• Длительность тайм-аута: ${botSettings.timeoutDuration} минут\n• Разрешить несколько игр: ${botSettings.allowMultipleGames ? 'Да' : 'Нет'}\n• Случайная игра: ${botSettings.randomGameEnabled ? 'Включена' : 'Выключена'}\n• Интервал случайной игры: ${botSettings.randomIntervalMin}-${botSettings.randomIntervalMax} минут\n• Целевой пользователь: ${targetUserText}\n• Целевой канал: ${targetChannelText}\n• Случайный выбор из списка: ${botSettings.randomTargetEnabled ? 'Включён' : 'Выключен'}\n• Игроков в списке: ${botSettings.randomUsers.length}\n• Отвечает только целевой игрок: ${botSettings.onlyTargetPlays ? 'Да' : 'Нет'}\n• Тайм-аут за пропуск игры: ${botSettings.timeoutOnMiss ? 'Включён' : 'Выключен'}\n• Исключённые пользователи: ${botSettings.excludedUsers.length}\n• Исключённые роли: ${botSettings.excludedRoles.length}\n• Исключённые каналы: ${botSettings.excludedChannels.length}`)
    .setColor('#2196F3');

  await message.reply({ embeds: [embed] });
}

// Команда !стоп — остановка активной игры администратором
async function stopGameCommand(message) {
  if (!isAdmin(message)) {
    await sendAccessDenied(message, 'остановки игры');
    return;
  }

  if (!activeGames.has(message.channel.id)) {
    const embed = new EmbedBuilder()
      .setTitle('Нет активной игры')
      .setDescription('В этом канале нет активной игры.')
      .setColor('#FF6B6B');

    await message.reply({ embeds: [embed] });
    return;
  }

  await endGame(message.channel.id, 'stopped');
}

// Команда !сброс — сброс всех настроек
async function resetSettingsCommand(message) {
  if (!isAdmin(message)) {
    await sendAccessDenied(message, 'сброса настроек');
    return;
  }

  resetBotSettings();

  const embed = new EmbedBuilder()
    .setTitle('Настройки сброшены')
    .setDescription('Все настройки возвращены к значениям по умолчанию. Планировщик случайных игр перезапущен, активные игры завершатся по своим таймерам.')
    .setColor('#4CAF50');

  await message.reply({ embeds: [embed] });
}

// Команда для настройки бота
async function handleSettingsCommand(message) {
  if (!isAdmin(message)) {
    await sendAccessDenied(message, 'изменения настроек');
    return;
  }

  const usageDescription = 'Использование: `!настроить <параметр> <значение>`\n\n**Основные параметры:**\n• слово - целевое слово для игры\n• время - время игры в минутах\n• бонус - секунды за правильный ответ\n• тайм-аут - длительность тайм-аута в минутах (до 40320)\n• множественные - разрешить несколько игр (да/нет)\n• случайная - включить/выключить случайные игры (да/нет)\n• интервал - интервал случайной игры (мин макс)\n• пользователь - фиксированный целевой игрок (упоминание/ID) или "нет"\n• канал - канал для случайных игр (<#канал>/ID) или "нет"\n\n**Случайный выбор игрока:**\n• выбор - включить/выключить выбор из списка (да/нет)\n• список - показать список игроков\n• список добавить <@user ...> - добавить игроков\n• список удалить <@user ...> - удалить игроков\n• список очистить - очистить список\n• строгий - отвечает только выбранный игрок (да/нет)\n• пропуск - тайм-аут целевому игроку, если он не ответил (да/нет)\n\n**Исключения:**\n• исключить пользователь <@user/ID>\n• исключить роль <@&role/ID>\n• исключить канал <#канал/ID>\n• вернуть пользователь/роль/канал <...>\n• вернуть все - очистить все исключения\n• исключения - показать исключения\n\n• сброс - сбросить все настройки';

  const args = message.content.trim().split(/\s+/);
  const param = (args[1] || '').toLowerCase();
  const rawValue = args.slice(2).join(' ').trim();
  const value = rawValue.toLowerCase();

  if (!param) {
    const embed = new EmbedBuilder()
      .setTitle('Неправильный формат')
      .setDescription(usageDescription)
      .setColor('#FF6B6B');

    await message.reply({ embeds: [embed] });
    return;
  }

  // Для показа списков значение не обязательно
  const allowEmptyValue = param === 'список' || param === 'исключения' || param === 'сброс';

  if (!rawValue && !allowEmptyValue) {
    const embed = new EmbedBuilder()
      .setTitle('Неправильный формат')
      .setDescription(usageDescription)
      .setColor('#FF6B6B');

    await message.reply({ embeds: [embed] });
    return;
  }

  let success = false;
  let messageText = '';
  let embedTitle = null;
  let embedColor = null;

  switch (param) {
    case 'слово': {
      botSettings.targetWord = rawValue;
      messageText = `Целевое слово успешно изменено на "${rawValue}"`;
      success = true;
      break;
    }
    case 'время': {
      const gameTime = parseInt(value, 10);

      if (isNaN(gameTime) || gameTime < 1) {
        messageText = 'Ошибка: время игры должно быть положительным числом';
      } else {
        botSettings.gameTime = gameTime;
        messageText = `Время игры успешно изменено на ${gameTime} минут`;
        success = true;
      }
      break;
    }
    case 'бонус': {
      const bonusSeconds = parseInt(value, 10);

      if (isNaN(bonusSeconds) || bonusSeconds < 0) {
        messageText = 'Ошибка: бонус должен быть неотрицательным числом секунд';
      } else {
        botSettings.bonusSeconds = bonusSeconds;
        messageText = `Бонус за правильный ответ успешно изменён на ${bonusSeconds} секунд`;
        success = true;
      }
      break;
    }
    case 'тайм-аут': {
      const timeout = parseInt(value, 10);

      if (isNaN(timeout) || timeout < 1 || timeout > 40320) {
        messageText = 'Ошибка: длительность тайм-аута должна быть от 1 до 40320 минут (28 дней)';
      } else {
        botSettings.timeoutDuration = timeout;
        messageText = `Длительность тайм-аута успешно изменена на ${timeout} минут`;
        success = true;
      }
      break;
    }
    case 'множественные': {
      const parsed = parseYesNo(value);

      if (parsed === null) {
        messageText = 'Ошибка: значение должно быть "да" или "нет"';
      } else {
        botSettings.allowMultipleGames = parsed;
        messageText = parsed ? 'Разрешены множественные игры' : 'Запрещены множественные игры';
        success = true;
      }
      break;
    }
    case 'случайная': {
      const parsed = parseYesNo(value);

      if (parsed === null) {
        messageText = 'Ошибка: значение должно быть "да" или "нет"';
      } else if (parsed) {
        botSettings.randomGameEnabled = true;
        messageText = 'Случайная игра включена';
        success = true;
        restartRandomSchedulers();
      } else {
        botSettings.randomGameEnabled = false;
        messageText = 'Случайная игра выключена';
        success = true;
        clearAllRandomTimers();
      }
      break;
    }
    case 'интервал': {
      const intervalArgs = value.split(/\s+/);

      if (intervalArgs.length !== 2) {
        messageText = 'Ошибка: интервал должен быть в формате "мин макс"';
      } else {
        const min = parseInt(intervalArgs[0], 10);
        const max = parseInt(intervalArgs[1], 10);

        if (isNaN(min) || isNaN(max) || min < 1 || max < min) {
          messageText = 'Ошибка: интервал должен содержать два положительных числа, где макс >= мин';
        } else {
          botSettings.randomIntervalMin = min;
          botSettings.randomIntervalMax = max;
          messageText = `Интервал случайной игры успешно изменён на ${min}-${max} минут`;
          success = true;
          restartRandomSchedulers();
        }
      }
      break;
    }
    case 'пользователь': {
      // Сброс фиксированного целевого пользователя
      if (value === 'нет' || value === 'no' || value === 'сброс') {
        botSettings.targetUser = null;
        messageText = 'Фиксированный целевой пользователь сброшен (теперь используется список или все игроки)';
        success = true;
        break;
      }

      const userIds = parseUserIds(rawValue);

      if (userIds.length !== 1) {
        messageText = 'Ошибка: укажите одного пользователя в формате @упоминание или ID (или "нет" для сброса)';
      } else {
        botSettings.targetUser = userIds[0];
        messageText = `Фиксированный целевой пользователь успешно установлен на <@${userIds[0]}>`;
        success = true;
      }
      break;
    }
    case 'список': {
      if (!rawValue) {
        success = true;
        embedTitle = 'Список игроков';
        embedColor = '#2196F3';
        messageText = buildRandomUsersText();
        break;
      }

      const listArgs = rawValue.split(/\s+/);
      const sub = (listArgs[0] || '').toLowerCase();
      const rest = listArgs.slice(1).join(' ');

      if (sub === 'показать' || sub === 'список' || sub === 'show') {
        success = true;
        embedTitle = 'Список игроков';
        embedColor = '#2196F3';
        messageText = buildRandomUsersText();
        break;
      }

      if (sub === 'добавить' || sub === 'добавь' || sub === 'add') {
        const userIds = parseUserIds(rest);

        if (userIds.length === 0) {
          messageText = 'Ошибка: укажите пользователей через упоминание или ID. Пример: `!настроить список добавить @user1 @user2`';
          break;
        }

        const added = [];
        const already = [];

        for (const id of userIds) {
          if (botSettings.randomUsers.includes(id)) {
            already.push(id);
          } else {
            botSettings.randomUsers.push(id);
            added.push(id);
          }
        }

        success = true;
        embedTitle = 'Список игроков';
        embedColor = added.length > 0 ? '#4CAF50' : '#FF9800';
        messageText = added.length > 0
          ? `Добавлены в список игроков: ${added.map(getUserDisplay).join(', ')}`
          : 'Все указанные пользователи уже есть в списке';

        if (added.length > 0 && already.length > 0) {
          messageText += `\nУже были в списке: ${already.map(getUserDisplay).join(', ')}`;
        }
        break;
      }

      if (sub === 'удалить' || sub === 'убери' || sub === 'remove') {
        const userIds = parseUserIds(rest);

        if (userIds.length === 0) {
          messageText = 'Ошибка: укажите пользователей для удаления. Пример: `!настроить список удалить @user1`';
          break;
        }

        const removed = [];
        const notFound = [];

        for (const id of userIds) {
          const index = botSettings.randomUsers.indexOf(id);
          if (index === -1) {
            notFound.push(id);
          } else {
            botSettings.randomUsers.splice(index, 1);
            removed.push(id);
          }
        }

        success = true;
        embedTitle = 'Список игроков';
        embedColor = removed.length > 0 ? '#4CAF50' : '#FF9800';
        messageText = removed.length > 0
          ? `Удалены из списка игроков: ${removed.map(getUserDisplay).join(', ')}`
          : 'Указанных пользователей нет в списке';

        if (removed.length > 0 && notFound.length > 0) {
          messageText += `\nНе найдены в списке: ${notFound.map(getUserDisplay).join(', ')}`;
        }
        break;
      }

      if (sub === 'очистить' || sub === 'clear') {
        botSettings.randomUsers = [];
        success = true;
        embedTitle = 'Список игроков';
        embedColor = '#4CAF50';
        messageText = 'Список игроков очищен';
        break;
      }

      messageText = 'Ошибка: используйте `список`, `список добавить <@user ...>`, `список удалить <@user ...>` или `список очистить`';
      break;
    }
    case 'выбор': {
      const parsed = parseYesNo(value);

      if (parsed === null) {
        messageText = 'Ошибка: значение должно быть "да" или "нет"';
      } else {
        botSettings.randomTargetEnabled = parsed;
        messageText = `Случайный выбор игрока из списка ${parsed ? 'включён' : 'выключен'}`;
        success = true;
      }
      break;
    }
    case 'строгий': {
      const parsed = parseYesNo(value);

      if (parsed === null) {
        messageText = 'Ошибка: значение должно быть "да" или "нет"';
      } else {
        botSettings.onlyTargetPlays = parsed;
        messageText = parsed
          ? 'Строгий режим включён: в игре с целевым игроком отвечает только он'
          : 'Строгий режим выключен: в игре могут отвечать все игроки';
        success = true;
      }
      break;
    }
    case 'пропуск': {
      const parsed = parseYesNo(value);

      if (parsed === null) {
        messageText = 'Ошибка: значение должно быть "да" или "нет"';
      } else {
        botSettings.timeoutOnMiss = parsed;
        messageText = parsed
          ? 'Тайм-аут за пропуск игры включён: целевой игрок получит тайм-аут, если не ответит до конца раунда'
          : 'Тайм-аут за пропуск игры выключен';
        success = true;
      }
      break;
    }
    case 'канал': {
      // Сброс целевого канала (возврат к каналам "общее"/"general")
      if (value === 'нет' || value === 'no' || value === 'сброс' || value === 'авто') {
        botSettings.targetChannelId = null;
        messageText = 'Целевой канал сброшен. Случайные игры будут запускаться в каналах "общее" или "general"';
        success = true;
        restartRandomSchedulers();
        break;
      }

      const channelIds = parseChannelIds(rawValue);

      if (channelIds.length !== 1) {
        messageText = 'Ошибка: укажите один канал в формате <#канал> или ID (или "нет" для авто-режима)';
        break;
      }

      const targetChannel = await resolveTextChannel(channelIds[0]);

      if (!targetChannel || !botCanSendToChannel(targetChannel)) {
        messageText = 'Ошибка: канал не найден, не является текстовым каналом сервера или бот не может писать в него';
        break;
      }

      if (botSettings.excludedChannels.includes(targetChannel.id)) {
        messageText = 'Ошибка: этот канал находится в исключениях. Сначала верните его командой `!настроить вернуть канал <#канал>`';
        break;
      }

      botSettings.targetChannelId = targetChannel.id;
      messageText = `Канал для случайных игр успешно изменён на <#${targetChannel.id}>`;
      success = true;
      restartRandomSchedulers();
      break;
    }
    case 'исключить': {
      const excArgs = rawValue.split(/\s+/);
      const type = (excArgs[0] || '').toLowerCase();
      const rest = excArgs.slice(1).join(' ');

      if (['пользователь', 'пользователя', 'user'].includes(type)) {
        const userIds = parseUserIds(rest);

        if (userIds.length === 0) {
          messageText = 'Ошибка: укажите пользователя. Пример: `!настроить исключить пользователь @user`';
          break;
        }

        const added = [];
        for (const id of userIds) {
          if (!botSettings.excludedUsers.includes(id)) {
            botSettings.excludedUsers.push(id);
            added.push(id);
          }
        }

        success = true;
        embedTitle = 'Исключения обновлены';
        embedColor = added.length > 0 ? '#4CAF50' : '#FF9800';
        messageText = added.length > 0
          ? `Пользователи добавлены в исключения (не выбираются и не получают тайм-аут): ${added.map(getUserDisplay).join(', ')}`
          : 'Указанные пользователи уже находятся в исключениях';
        break;
      }

      if (['роль', 'роли', 'role'].includes(type)) {
        const roleIds = parseRoleIds(rest);

        if (roleIds.length === 0) {
          messageText = 'Ошибка: укажите роль. Пример: `!настроить исключить роль @role`';
          break;
        }

        const added = [];
        for (const id of roleIds) {
          if (!botSettings.excludedRoles.includes(id)) {
            botSettings.excludedRoles.push(id);
            added.push(id);
          }
        }

        success = true;
        embedTitle = 'Исключения обновлены';
        embedColor = added.length > 0 ? '#4CAF50' : '#FF9800';
        messageText = added.length > 0
          ? `Роли добавлены в исключения (их участники не выбираются и не получают тайм-аут): ${added.map(getRoleDisplay).join(', ')}`
          : 'Указанные роли уже находятся в исключениях';
        break;
      }

      if (['канал', 'канала', 'channel'].includes(type)) {
        const channelIds = parseChannelIds(rest);

        if (channelIds.length === 0) {
          messageText = 'Ошибка: укажите канал. Пример: `!настроить исключить канал #канал`';
          break;
        }

        const added = [];
        const invalid = [];

        for (const id of channelIds) {
          const channel = await resolveTextChannel(id);
          if (!channel) {
            invalid.push(id);
            continue;
          }

          if (!botSettings.excludedChannels.includes(id)) {
            botSettings.excludedChannels.push(id);
            added.push(id);
          }
        }

        if (added.length === 0 && invalid.length === channelIds.length) {
          messageText = `Ошибка: каналы не найдены или не являются текстовыми: ${invalid.map((id) => `\`${id}\``).join(', ')}`;
          break;
        }

        if (added.length > 0) {
          restartRandomSchedulers();
        }

        success = true;
        embedTitle = 'Исключения обновлены';
        embedColor = added.length > 0 ? '#4CAF50' : '#FF9800';
        messageText = added.length > 0
          ? `Каналы добавлены в исключения (случайные игры в них не запускаются): ${added.map(getChannelDisplay).join(', ')}`
          : 'Указанные каналы уже находятся в исключениях';

        if (invalid.length > 0) {
          messageText += `\nНе найдены или не являются текстовыми: ${invalid.map((id) => `\`${id}\``).join(', ')}`;
        }
        break;
      }

      messageText = 'Ошибка: используйте `исключить пользователь <@user/ID>`, `исключить роль <@&role/ID>` или `исключить канал <#канал/ID>`';
      break;
    }
    case 'вернуть': {
      const retArgs = rawValue.split(/\s+/);
      const type = (retArgs[0] || '').toLowerCase();
      const rest = retArgs.slice(1).join(' ');

      if (type === 'все' || type === 'all') {
        botSettings.excludedUsers = [];
        botSettings.excludedRoles = [];
        botSettings.excludedChannels = [];
        restartRandomSchedulers();
        success = true;
        embedTitle = 'Исключения обновлены';
        embedColor = '#4CAF50';
        messageText = 'Все исключения очищены';
        break;
      }

      let source = null;
      let ids = [];
      let typeName = '';

      if (['пользователь', 'пользователя', 'user'].includes(type)) {
        source = botSettings.excludedUsers;
        ids = parseUserIds(rest);
        typeName = 'пользователь';
      } else if (['роль', 'роли', 'role'].includes(type)) {
        source = botSettings.excludedRoles;
        ids = parseRoleIds(rest);
        typeName = 'роль';
      } else if (['канал', 'канала', 'channel'].includes(type)) {
        source = botSettings.excludedChannels;
        ids = parseChannelIds(rest);
        typeName = 'канал';
      }

      if (!source) {
        messageText = 'Ошибка: используйте `вернуть пользователь <@user/ID>`, `вернуть роль <@&role/ID>`, `вернуть канал <#канал/ID>` или `вернуть все`';
        break;
      }

      if (ids.length === 0) {
        messageText = `Ошибка: укажите ${typeName} для возврата из исключений`;
        break;
      }

      const removed = [];
      const notFound = [];

      for (const id of ids) {
        const index = source.indexOf(id);
        if (index === -1) {
          notFound.push(id);
        } else {
          source.splice(index, 1);
          removed.push(id);
        }
      }

      const isChannelType = ['канал', 'канала', 'channel'].includes(type);
      const isRoleType = ['роль', 'роли', 'role'].includes(type);

      if (removed.length > 0 && isChannelType) {
        restartRandomSchedulers();
      }

      success = true;
      embedTitle = 'Исключения обновлены';
      embedColor = removed.length > 0 ? '#4CAF50' : '#FF9800';
      messageText = removed.length > 0
        ? `Возвращены из исключений: ${removed.map((id) => (isChannelType ? getChannelDisplay(id) : isRoleType ? getRoleDisplay(id) : getUserDisplay(id))).join(', ')}`
        : 'Указанные элементы не найдены в исключениях';

      if (removed.length > 0 && notFound.length > 0) {
        messageText += `\nНе найдены в исключениях: ${notFound.join(', ')}`;
      }
      break;
    }
    case 'исключения': {
      if (rawValue) {
        messageText = 'Ошибка: для просмотра используйте `!исключения` или `!настроить исключения` без параметров';
        break;
      }

      success = true;
      embedTitle = 'Исключения';
      embedColor = '#2196F3';
      messageText = buildExclusionsText();
      break;
    }
    case 'сброс': {
      resetBotSettings();
      success = true;
      messageText = 'Все настройки сброшены к значениям по умолчанию. Планировщик случайных игр перезапущен.';
      break;
    }
    default:
      messageText = `Неизвестный параметр: ${param}\n\nДоступные параметры:\n• слово\n• время\n• бонус\n• тайм-аут\n• множественные\n• случайная\n• интервал\n• пользователь\n• канал\n• список\n• выбор\n• строгий\n• пропуск\n• исключить\n• вернуть\n• исключения\n• сброс`;
  }

  const embed = new EmbedBuilder()
    .setTitle(embedTitle || (success ? 'Настройки обновлены' : 'Ошибка настройки'))
    .setDescription(messageText)
    .setColor(embedColor || (success ? '#4CAF50' : '#FF6B6B'));

  await message.reply({ embeds: [embed] });
}

// Единый обработчик всех сообщений
client.on('messageCreate', async (message) => {
  // Пропускаем сообщения от ботов
  if (message.author.bot) return;

  // Работаем только на сервере
  if (!message.guild || !message.member) return;

  const content = message.content.trim();
  if (!content) return;

  const lowerContent = content.toLowerCase();

  try {
    // Команды
    if (lowerContent === '!играть') {
      await startGame(message);
      return;
    }

    if (lowerContent === '!статус') {
      await showStatus(message);
      return;
    }

    if (lowerContent === '!помощь') {
      await showHelp(message);
      return;
    }

    if (lowerContent === '!настройки') {
      await showSettings(message);
      return;
    }

    if (lowerContent === '!список') {
      await showRandomUsers(message);
      return;
    }

    if (lowerContent === '!исключения') {
      await showExclusions(message);
      return;
    }

    if (lowerContent === '!рандом') {
      await showRandomPlayer(message);
      return;
    }

    if (lowerContent === '!стоп') {
      await stopGameCommand(message);
      return;
    }

    if (lowerContent === '!сброс') {
      await resetSettingsCommand(message);
      return;
    }

    if (lowerContent === '!настроить' || lowerContent.startsWith('!настроить ')) {
      await handleSettingsCommand(message);
      return;
    }

    // Любые другие сообщения, начинающиеся с "!", считаем командами и не штрафуем за них
    if (lowerContent.startsWith('!')) return;

    // Проверяем, если это ответ на активную игру
    const gameData = activeGames.get(message.channel.id);
    if (!gameData) return;

    // В строгом режиме в игре с целевым игроком отвечает только он
    if (gameData.targetUser && botSettings.onlyTargetPlays && message.author.id !== gameData.targetUser) {
      return;
    }

    // Проверяем, правильно ли игрок написал слово
    if (lowerContent === botSettings.targetWord.toLowerCase()) {
      await handleCorrectWord(message, gameData);
    } else {
      await handleIncorrectWord(message, gameData);
    }
  } catch (error) {
    console.error('Ошибка при обработке сообщения:', error);
  }
});

// Обработка ошибок
client.on('error', (error) => {
  console.error('Ошибка Discord-бота:', error);
});

// Запуск бота
client.once('ready', () => {
  console.log(`Бот ${client.user.tag} запущен!`);

  // Автоматически запускаем планировщик случайных игр для целевого канала
  // (или для каналов "общее"/"general", если targetChannelId не задан)
  scheduleRandomGamesForTargetChannels();
});

// Авторизация бота
client.login(process.env.DISCORD_TOKEN).catch((error) => {
  console.error('Не удалось авторизовать бота. Проверьте DISCORD_TOKEN в файле .env:', error);
});









