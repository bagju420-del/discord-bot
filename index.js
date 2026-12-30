const { Client, GatewayIntentBits, Collection, EmbedBuilder, PermissionsBitField } = require('discord.js');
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

// Хранение активных игр
const activeGames = new Collection();

// Настройки бота (по умолчанию)
const botSettings = {
  targetWord: "привет",
  gameTime: 10, // минут
  timeoutDuration: 10, // минут
  allowMultipleGames: true,
  randomIntervalMin: 5, // минимальный интервал в минутах
  randomIntervalMax: 15, // максимальный интервал в минутах
  randomGameEnabled: false, // включена ли случайная игра
  targetUser: null // конкретный пользователь для игры
};

// Хранение активных таймеров
const activeTimers = new Collection();

// Команда для запуска игры
client.on('messageCreate', async (message) => {
  // Пропускаем сообщения от бота
  if (message.author.bot) return;
  
  // Команда для запуска игры
  if (message.content.toLowerCase() === '!играть') {
    await startGame(message);
  }
  
  // Проверяем, если это ответ на активную игру
  if (activeGames.has(message.channel.id)) {
    const gameData = activeGames.get(message.channel.id);
    
    // Проверяем, правильно ли игрок написал слово
    if (message.content.toLowerCase() === botSettings.targetWord.toLowerCase()) {
      await handleCorrectWord(message, gameData);
    } else {
      // Если игрок написал что-то другое, проверяем, не является ли это командой
      if (!message.content.startsWith('!')) {
        await handleIncorrectWord(message, gameData);
      }
    }
  }
});

// Начало игры
async function startGame(message) {
  const channel = message.channel;
  
  // Проверяем, есть ли уже активная игра в этом канале
  if (activeGames.has(channel.id) && !botSettings.allowMultipleGames) {
    const existingGame = activeGames.get(channel.id);
    const timeLeft = Math.ceil((existingGame.endTime - Date.now()) / 60000);
    
    const embed = new EmbedBuilder()
      .setTitle('Игра уже запущена!')
      .setDescription(`Игра уже активна в этом канале. Осталось времени: ${timeLeft} минут`)
      .setColor('#FF6B6B');
    
    await message.reply({ embeds: [embed] });
    return;
  }
  
  // Если указан конкретный пользователь, проверяем, является ли он автором сообщения
  if (botSettings.targetUser && message.author.id !== botSettings.targetUser) {
    const embed = new EmbedBuilder()
      .setTitle('Игра для другого пользователя')
      .setDescription(`Эта игра предназначена для пользователя <@${botSettings.targetUser}>`)
      .setColor('#FF6B6B');
    
    await message.reply({ embeds: [embed] });
    return;
  }
  
  // Создаем новую игру
  const gameData = {
    channelId: channel.id,
    startTime: Date.now(),
    endTime: Date.now() + botSettings.gameTime * 60000, // Используем настройки
    players: new Set([message.author.id]),
    timeoutDuration: botSettings.timeoutDuration * 60000, // Используем настройки
    targetUser: botSettings.targetUser // добавляем информацию о целевом пользователе
  };
  
  activeGames.set(channel.id, gameData);
  
  // Отправляем сообщение о начале игры
  let description = `Игра началась! Чтобы выиграть, напишите слово "${botSettings.targetWord}" в этом чате до окончания времени.\n\nВремя: ${botSettings.gameTime} минут`;
  
  if (botSettings.targetUser) {
    description += `\n\nЭта игра предназначена для: <@${botSettings.targetUser}>`;
  }
  
  const embed = new EmbedBuilder()
    .setTitle('Новая игра!')
    .setDescription(description)
    .setColor('#4CAF50')
    .setTimestamp();
  
  await message.reply({ embeds: [embed] });
  
  // Создаем таймер для завершения игры
  setTimeout(() => {
    endGame(channel.id);
  }, botSettings.gameTime * 60000);
}

// Обработка правильного слова
async function handleCorrectWord(message, gameData) {
  // Проверяем, является ли игрок участником игры
  if (!gameData.players.has(message.author.id)) {
    gameData.players.add(message.author.id);
  }
  
  const timeLeft = Math.ceil((gameData.endTime - Date.now()) / 60000);
  
  const embed = new EmbedBuilder()
    .setTitle('Правильно!')
    .setDescription(`${message.author.tag} написал(а) слово "${botSettings.targetWord}" правильно!\n\nОсталось времени: ${timeLeft} минут`)
    .setColor('#4CAF50');
  
  await message.reply({ embeds: [embed] });
  
  // Если игрок написал слово правильно, добавляем ему 30 секунд к времени
  gameData.endTime += 30000;
  
  // Обновляем таймер игры
  const existingTimer = activeGames.get(message.channel.id);
  if (existingTimer) {
    existingTimer.endTime = gameData.endTime;
  }
  
  // Перезапускаем таймер
  setTimeout(() => {
    endGame(message.channel.id);
  }, 30000);
}

// Обработка неправильного слова
async function handleIncorrectWord(message, gameData) {
  const timeLeft = Math.ceil((gameData.endTime - Date.now()) / 60000);
  
  const embed = new EmbedBuilder()
    .setTitle('Неправильное слово!')
    .setDescription(`${message.author.tag} написал(а) неправильное слово. Попробуйте снова!\n\nОсталось времени: ${timeLeft} минут`)
    .setColor('#FF6B6B');
  
  await message.reply({ embeds: [embed] });
}

// Завершение игры
async function endGame(channelId) {
  const gameData = activeGames.get(channelId);
  
  if (!gameData) return;
  
  const channel = client.channels.cache.get(channelId);
  
  if (!channel) return;
  
  // Удаляем игру из активных
  activeGames.delete(channelId);
  
  // Создаем сообщение о завершении игры
  const embed = new EmbedBuilder()
    .setTitle('Игра завершена!')
    .setDescription(`Время вышло! Игра в канале ${channel.name} завершена.`)
    .setColor('#FF6B6B')
    .setTimestamp();
  
  await channel.send({ embeds: [embed] });
  
  // Если включена случайная игра, планируем следующую
  if (botSettings.randomGameEnabled) {
    scheduleRandomGame(channel);
  }
}

// Планирование случайной игры
function scheduleRandomGame(channel) {
  // Генерируем случайное время в минутах
  const randomMinutes = Math.floor(Math.random() * (botSettings.randomIntervalMax - botSettings.randomIntervalMin + 1)) + botSettings.randomIntervalMin;
  
  // Создаем таймер
  const timer = setTimeout(async () => {
    await startRandomGame(channel);
  }, randomMinutes * 60000);
  
  // Сохраняем таймер для возможности отмены
  activeTimers.set(channel.id, timer);
}

// Запуск случайной игры
async function startRandomGame(channel) {
  // Удаляем старый таймер
  if (activeTimers.has(channel.id)) {
    clearTimeout(activeTimers.get(channel.id));
    activeTimers.delete(channel.id);
  }
  
  // Создаем сообщение о случайной игре
  const embed = new EmbedBuilder()
    .setTitle('Случайная игра!')
    .setDescription(`Случайная игра началась! Напишите слово "${botSettings.targetWord}" в этом чате.`)
    .setColor('#FF9800')
    .setTimestamp();
  
  await channel.send({ embeds: [embed] });
  
  // Создаем новую игру
  const gameData = {
    channelId: channel.id,
    startTime: Date.now(),
    endTime: Date.now() + botSettings.gameTime * 60000,
    players: new Set(),
    timeoutDuration: botSettings.timeoutDuration * 60000
  };
  
  activeGames.set(channel.id, gameData);
  
  // Создаем таймер для завершения игры
  setTimeout(() => {
    endGame(channel.id);
  }, botSettings.gameTime * 60000);
}

// Обработка команды для проверки статуса игры
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  
  if (message.content.toLowerCase() === '!статус') {
    const channel = message.channel;
    
    if (activeGames.has(channel.id)) {
      const gameData = activeGames.get(channel.id);
      const timeLeft = Math.ceil((gameData.endTime - Date.now()) / 60000);
      
      const embed = new EmbedBuilder()
        .setTitle('Статус игры')
        .setDescription(`Игра активна в этом канале.\n\nОсталось времени: ${timeLeft} минут\nКоличество игроков: ${gameData.players.size}`)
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
});

// Обработка команды для получения помощи
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  
  if (message.content.toLowerCase() === '!помощь') {
    const embed = new EmbedBuilder()
      .setTitle('Помощь по боту')
      .setDescription('**Доступные команды:**\n\n`!играть` - Начать новую игру\n`!статус` - Проверить статус игры\n`!помощь` - Показать это сообщение\n`!настройки` - Показать текущие настройки\n`!настроить <параметр> <значение>` - Изменить настройки')
      .setColor('#2196F3');
    
    await message.reply({ embeds: [embed] });
  }
});

// Команда для просмотра настроек
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  
  if (message.content.toLowerCase() === '!настройки') {
    // Проверяем, есть ли права администратора
    if (!message.member.permissions.has(PermissionsBitField.Flags.Administrator)) {
      const embed = new EmbedBuilder()
        .setTitle('Доступ запрещен')
        .setDescription('У вас нет прав администратора для просмотра настроек.')
        .setColor('#FF6B6B');
      
      await message.reply({ embeds: [embed] });
      return;
    }
    
    const targetUserText = botSettings.targetUser ? `<@${botSettings.targetUser}>` : 'Не указан';
    
    const embed = new EmbedBuilder()
      .setTitle('Настройки бота')
      .setDescription(`Текущие настройки бота:\n\n• Целевое слово: ${botSettings.targetWord}\n• Время игры: ${botSettings.gameTime} минут\n• Длительность тайм-аута: ${botSettings.timeoutDuration} минут\n• Разрешить несколько игр: ${botSettings.allowMultipleGames ? 'Да' : 'Нет'}\n• Случайная игра: ${botSettings.randomGameEnabled ? 'Включена' : 'Выключена'}\n• Интервал случайной игры: ${botSettings.randomIntervalMin}-${botSettings.randomIntervalMax} минут\n• Целевой пользователь: ${targetUserText}`)
      .setColor('#2196F3');
    
    await message.reply({ embeds: [embed] });
  }
});

// Команда для настройки бота
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  
  if (message.content.toLowerCase().startsWith('!настроить ')) {
    // Проверяем, есть ли права администратора
    if (!message.member.permissions.has(PermissionsBitField.Flags.Administrator)) {
      const embed = new EmbedBuilder()
        .setTitle('Доступ запрещен')
        .setDescription('У вас нет прав администратора для изменения настроек.')
        .setColor('#FF6B6B');
      
      await message.reply({ embeds: [embed] });
      return;
    }
    
    const args = message.content.toLowerCase().split(' ');
    
    if (args.length < 3) {
      const embed = new EmbedBuilder()
        .setTitle('Неправильный формат')
        .setDescription('Использование: `!настроить <параметр> <значение>`\n\nДоступные параметры:\n• слово - целевое слово для игры\n• время - время игры в минутах\n• тайм-аут - длительность тайм-аута в минутах\n• множественные - разрешить несколько игр (да/нет)\n• случайная - включить/выключить случайную игру (да/нет)\n• интервал - интервал случайной игры (мин макс)\n• пользователь - указать целевого пользователя (ID или @упоминание)')
        .setColor('#FF6B6B');
      
      await message.reply({ embeds: [embed] });
      return;
    }
    
    const param = args[1];
    const value = args.slice(2).join(' ');
    
    let success = false;
    let messageText = '';
    
    switch (param) {
      case 'слово':
        botSettings.targetWord = value;
        messageText = `Целевое слово успешно изменено на "${value}"`;
        success = true;
        break;
      case 'время':
        const gameTime = parseInt(value);
        if (isNaN(gameTime) || gameTime < 1) {
          messageText = 'Ошибка: время игры должно быть положительным числом';
        } else {
          botSettings.gameTime = gameTime;
          messageText = `Время игры успешно изменено на ${gameTime} минут`;
          success = true;
        }
        break;
      case 'тайм-аут':
        const timeout = parseInt(value);
        if (isNaN(timeout) || timeout < 1) {
          messageText = 'Ошибка: длительность тайм-аута должна быть положительным числом';
        } else {
          botSettings.timeoutDuration = timeout;
          messageText = `Длительность тайм-аута успешно изменена на ${timeout} минут`;
          success = true;
        }
        break;
      case 'множественные':
        if (value === 'да' || value === 'yes' || value === '1') {
          botSettings.allowMultipleGames = true;
          messageText = 'Разрешены множественные игры';
          success = true;
        } else if (value === 'нет' || value === 'no' || value === '0') {
          botSettings.allowMultipleGames = false;
          messageText = 'Запрещены множественные игры';
          success = true;
        } else {
          messageText = 'Ошибка: значение должно быть "да" или "нет"';
        }
        break;
      case 'случайная':
        if (value === 'да' || value === 'yes' || value === '1') {
          botSettings.randomGameEnabled = true;
          messageText = 'Случайная игра включена';
          success = true;
        } else if (value === 'нет' || value === 'no' || value === '0') {
          botSettings.randomGameEnabled = false;
          messageText = 'Случайная игра выключена';
          success = true;
        } else {
          messageText = 'Ошибка: значение должно быть "да" или "нет"';
        }
        break;
      case 'интервал':
        const intervalArgs = value.split(' ');
        if (intervalArgs.length !== 2) {
          messageText = 'Ошибка: интервал должен быть в формате "мин макс"';
        } else {
          const min = parseInt(intervalArgs[0]);
          const max = parseInt(intervalArgs[1]);
          if (isNaN(min) || isNaN(max) || min < 1 || max < min) {
            messageText = 'Ошибка: интервал должен содержать два положительных числа, где макс > мин';
          } else {
            botSettings.randomIntervalMin = min;
            botSettings.randomIntervalMax = max;
            messageText = `Интервал случайной игры успешно изменен на ${min}-${max} минут`;
            success = true;
          }
        }
        break;
      case 'пользователь':
        // Проверяем, является ли значение упоминанием пользователя
        const userMatch = value.match(/<@!?(\d+)>/);
        let userId = null;
        
        if (userMatch) {
          userId = userMatch[1];
        } else {
          // Проверяем, является ли значение ID пользователя
          if (value.match(/^\d+$/)) {
            userId = value;
          }
        }
        
        if (userId) {
          botSettings.targetUser = userId;
          messageText = `Целевой пользователь успешно установлен на <@${userId}>`;
          success = true;
        } else {
          messageText = 'Ошибка: укажите пользователя в формате @упоминание или ID';
        }
        break;
      default:
        messageText = `Неизвестный параметр: ${param}\n\nДоступные параметры:\n• слово\n• время\n• тайм-аут\n• множественные\n• случайная\n• интервал\n• пользователь`;
    }
    
    if (success) {
      const embed = new EmbedBuilder()
        .setTitle('Настройки обновлены')
        .setDescription(messageText)
        .setColor('#4CAF50');
      
      await message.reply({ embeds: [embed] });
    } else {
      const embed = new EmbedBuilder()
        .setTitle('Ошибка настройки')
        .setDescription(messageText)
        .setColor('#FF6B6B');
      
      await message.reply({ embeds: [embed] });
    }
  }
});

// Обработка ошибок
client.on('error', (error) => {
  console.error('Ошибка Discord-бота:', error);
});

// Запуск бота
client.once('ready', async () => {
  console.log(`Бот ${client.user.tag} запущен!`);
  
  // При запуске бота можно запланировать случайные игры для всех текстовых каналов
  // Это можно раскомментировать, если нужно
  /*
  const guilds = client.guilds.cache.array();
  for (const guild of guilds) {
    const textChannels = guild.channels.cache.filter(channel => channel.type === 0); // текстовые каналы
    for (const channel of textChannels) {
      if (botSettings.randomGameEnabled) {
        scheduleRandomGame(channel);
      }
    }
  }
  */
});

// Запуск бота
client.login(process.env.DISCORD_TOKEN);