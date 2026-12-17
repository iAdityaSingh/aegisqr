-- Demo data only. Invented dishes and prices (paise): replace with the real menu.
INSERT INTO tables (table_no) SELECT g FROM generate_series(1, 8) g;
INSERT INTO menu_items (category, category_sort, name, description, allergens, price_paise, sort) VALUES
 ('Starters',1,'Crispy Corn','Sweet corn tossed with pepper and lime','',18000,1),
 ('Starters',1,'Paneer Tikka','Charred cottage cheese, mint chutney','Dairy',26000,2),
 ('Mains',2,'Dal Makhani','Slow-cooked black lentils','Dairy',24000,1),
 ('Mains',2,'Veg Biryani','Fragrant rice with vegetables and raita','Dairy',27000,2),
 ('Mains',2,'Peanut Chicken Curry','House curry with roasted peanuts','Peanuts',31000,3),
 ('Drinks',3,'Masala Chai','Spiced milk tea','Dairy',4000,1),
 ('Drinks',3,'Fresh Lime Soda','Sweet or salted','',7000,2);
